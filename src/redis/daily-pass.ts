import { randomUUID } from 'node:crypto';

import type { RunLogger } from '@denipetrov/spirit-link/logging';

import { describeError } from '../common/utils/errors.js';
import type { RedisService } from './redis.service.js';

/** How long a running pass holds its lock: past the slowest pass, short enough to retry soon after a crash. */
export const DAILY_PASS_LOCK_SECONDS = 600;

/**
 * Once-a-day work shared by every replica (`BossIconsJob`, `SpecsJob`).
 *
 * Two keys, so a replica killed mid-pass costs an hour, not a day:
 * - `<prefix>job:<name>:done` says a pass finished, for `doneSeconds`. Its
 *   value is a fingerprint of what the pass covered: a pass is due again as
 *   soon as the fingerprint changes (a new raid's bosses), not only tomorrow.
 * - `<prefix>job:<name>:lock` is held while a pass runs, `DAILY_PASS_LOCK_SECONDS`
 *   at most, so two replicas never run one together. A pass that fails leaves
 *   no done stamp, and the next hourly check on any replica runs it again.
 *
 * Without Redis nothing runs: there is nowhere to store a result anyway.
 */
export class DailyPass {
  constructor(
    private readonly redis: RedisService,
    private readonly name: string,
    private readonly logger: RunLogger,
  ) {}

  /** A token to run a pass with, or null when none is due or another replica runs one. */
  async begin(fingerprint: string): Promise<string | null> {
    try {
      if ((await this.redis.client.get(this.doneKey)) === fingerprint) return null;

      const token = randomUUID();
      const claimed = await this.redis.client.set(this.lockKey, token, {
        condition: 'NX',
        expiration: { type: 'EX', value: DAILY_PASS_LOCK_SECONDS },
      });
      if (claimed !== 'OK') return null;

      // A pass on another replica may have finished between the two reads.
      if ((await this.redis.client.get(this.doneKey)) === fingerprint) {
        await this.release(token);
        return null;
      }

      return token;
    } catch (error) {
      this.logger.warn(`${this.name} pass not claimed: ${describeError(error)}`);
      return null;
    }
  }

  /** Ends a pass: a complete one stamps `fingerprint` as done for `doneSeconds`. */
  async end(token: string, complete: boolean, fingerprint: string, doneSeconds: number) {
    try {
      if (complete) {
        await this.redis.client.set(this.doneKey, fingerprint, {
          expiration: { type: 'EX', value: doneSeconds },
        });
      }
    } catch (error) {
      this.logger.warn(`${this.name} pass not stamped done: ${describeError(error)}`);
    }
    await this.release(token);
  }

  private async release(token: string): Promise<void> {
    try {
      await this.redis.client.eval(RELEASE_SCRIPT, { keys: [this.lockKey], arguments: [token] });
    } catch (error) {
      this.logger.warn(`${this.name} lock not released, it expires: ${describeError(error)}`);
    }
  }

  private get doneKey(): string {
    return this.redis.key('job', this.name, 'done');
  }

  private get lockKey(): string {
    return this.redis.key('job', this.name, 'lock');
  }
}

const RELEASE_SCRIPT = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('DEL', KEYS[1])
end
return 0`;
