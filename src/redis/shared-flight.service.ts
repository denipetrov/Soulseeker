import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

import { Injectable, Logger } from '@nestjs/common';

import { describeError } from '../common/utils/errors.js';
import { RedisService } from './redis.service.js';

/** How long a claimed load may hold its lock: past the slowest page (~14 upstream calls, 10 s each at worst). */
export const FLIGHT_LOCK_MS = 30_000;
/** How often a waiting caller looks for the other replica's result. */
export const FLIGHT_POLL_MS = 150;
/** How often a loader renews its lock: well inside its expiry, so a slow load keeps it. */
export const FLIGHT_HEARTBEAT_MS = FLIGHT_LOCK_MS / 3;
/**
 * How long a load that found nothing (null: no such character, run or post)
 * is remembered, so replicas waiting on it, and callers right after, answer
 * the same without asking the upstream again one after another. Short: a
 * character mid-transfer shows up again within seconds.
 */
export const FLIGHT_NONE_MS = 10_000;

/** What a flight answered, and whether this caller is the one that loaded it. */
export interface Flight<T> {
  value: T;
  /**
   * True only for the one caller, on one replica, whose `load` ran. Callers that
   * waited for it — on this replica or another — get false. Work that must
   * happen once per fetch (a sync to Rankwarden) keys off this.
   */
  loaded: boolean;
}

/**
 * One load per key across every replica.
 *
 * `SingleFlight` shares a load between callers of one process. With two to six
 * replicas behind round-robin, the same uncached page asked on two of them was
 * still fetched twice, spending the upstream budget twice and pushing the same
 * ratings to Rankwarden twice, which rotates `previousRating` a second time and
 * hides the movement (prodlike report, ISSUE-01).
 *
 * Here the first caller claims `<prefix>lock:<key>` with `SET NX PX` and loads.
 * `load` must store its result where `peek` reads it (the cache) before it
 * returns: the lock is released only after, so a waiter that sees the lock gone
 * always finds the result. Every other caller polls `peek` until it answers;
 * if the lock goes away with nothing to peek (the load failed, or found
 * nothing), the waiter claims the lock itself and loads.
 *
 * `peek` must answer only a result newer than what the caller already had —
 * for a forced refresh, the fresh copy it found does not count.
 *
 * The loader renews its lock while it loads (`FLIGHT_HEARTBEAT_MS`), so a slow
 * load (a budget wait, retries) is not taken for a dead one and loaded twice.
 * A lock left by a killed replica expires within `FLIGHT_LOCK_MS`. A waiter
 * that runs out of time while the lock is still held loads for itself, but
 * with `loaded: false`: the holder is alive and does the once-per-fetch work.
 *
 * A load that answers null leaves `<prefix>flight-none:<key>` for
 * `FLIGHT_NONE_MS`, which the waiters and the next callers answer null from.
 *
 * Fails open: without Redis every caller loads, as before.
 */
@Injectable()
export class SharedFlight {
  private readonly logger = new Logger(SharedFlight.name);
  private readonly local = new Map<string, Promise<Flight<unknown>>>();

  constructor(private readonly redis: RedisService) {}

  async run<T>(
    key: string,
    load: () => Promise<T>,
    peek: () => Promise<T | null>,
  ): Promise<Flight<T>> {
    const pending = this.local.get(key) as Promise<Flight<T>> | undefined;
    if (pending) return pending.then(({ value }) => ({ value, loaded: false }));

    const started = this.acrossReplicas(key, load, peek).finally(() => this.local.delete(key));
    this.local.set(key, started);

    return started;
  }

  private async acrossReplicas<T>(
    key: string,
    load: () => Promise<T>,
    peek: () => Promise<T | null>,
  ): Promise<Flight<T>> {
    const lockKey = this.redis.key('lock', key);
    const noneKey = this.redis.key('flight-none', key);
    const deadline = Date.now() + FLIGHT_LOCK_MS;

    for (;;) {
      const token = randomUUID();

      if (await this.claim(lockKey, token)) {
        const heartbeat = setInterval(() => void this.renew(lockKey, token), FLIGHT_HEARTBEAT_MS);
        heartbeat.unref();
        try {
          // Another replica may have stored it between our cache read and the claim.
          const stored = await peek();
          if (stored !== null) return { value: stored, loaded: false };
          if (await this.foundNothing(noneKey)) return { value: null as T, loaded: false };

          const value = await load();
          if (value === null) await this.rememberNothing(noneKey);

          return { value, loaded: true };
        } finally {
          clearInterval(heartbeat);
          await this.release(lockKey, token);
        }
      }

      // Another replica is loading it: wait for its result.
      for (;;) {
        if (Date.now() >= deadline) {
          // The lock is still renewed, so its holder is alive and will do the
          // once-per-fetch work: this caller only gets an answer.
          this.logger.warn(`Gave up waiting for ${key}; loading it here, without its sync`);
          return { value: await load(), loaded: false };
        }

        await sleep(FLIGHT_POLL_MS);
        // Held first, then peek: the loader stores before it releases, so a
        // lock seen gone means its result, if any, is already readable.
        const held = await this.held(lockKey);
        const stored = await peek();
        if (stored !== null) return { value: stored, loaded: false };
        if (!held) {
          if (await this.foundNothing(noneKey)) return { value: null as T, loaded: false };
          break;
        }
      }
    }
  }

  /** True when this caller holds the lock, or when Redis cannot say (fail open). */
  private async claim(lockKey: string, token: string): Promise<boolean> {
    try {
      const claimed = await this.redis.client.set(lockKey, token, {
        condition: 'NX',
        expiration: { type: 'PX', value: FLIGHT_LOCK_MS },
      });

      return claimed === 'OK';
    } catch (error) {
      this.logger.warn(`Flight lock unavailable, loading anyway: ${describeError(error)}`);
      return true;
    }
  }

  private async held(lockKey: string): Promise<boolean> {
    try {
      return (await this.redis.client.exists(lockKey)) === 1;
    } catch {
      return false;
    }
  }

  /** Extends the lock while this caller still holds it. */
  private async renew(lockKey: string, token: string): Promise<void> {
    try {
      await this.redis.client.eval(RENEW_SCRIPT, {
        keys: [lockKey],
        arguments: [token, String(FLIGHT_LOCK_MS)],
      });
    } catch (error) {
      this.logger.warn(`Flight lock not renewed: ${describeError(error)}`);
    }
  }

  private async foundNothing(noneKey: string): Promise<boolean> {
    try {
      return (await this.redis.client.exists(noneKey)) === 1;
    } catch {
      return false;
    }
  }

  private async rememberNothing(noneKey: string): Promise<void> {
    try {
      await this.redis.client.set(noneKey, '1', {
        expiration: { type: 'PX', value: FLIGHT_NONE_MS },
      });
    } catch (error) {
      this.logger.warn(`Empty flight not remembered: ${describeError(error)}`);
    }
  }

  /** Deletes the lock only if it is still this caller's: it may have expired and been claimed again. */
  private async release(lockKey: string, token: string): Promise<void> {
    try {
      await this.redis.client.eval(RELEASE_SCRIPT, { keys: [lockKey], arguments: [token] });
    } catch (error) {
      this.logger.warn(`Flight lock not released, it expires on its own: ${describeError(error)}`);
    }
  }
}

const RENEW_SCRIPT = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('PEXPIRE', KEYS[1], ARGV[2])
end
return 0`;

const RELEASE_SCRIPT = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('DEL', KEYS[1])
end
return 0`;
