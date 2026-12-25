import { Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { RunLogger, withRunId } from '@denipetrov/spirit-link/logging';

import { afterResponse } from '../../common/logging/after-response.js';
import { RunKind } from '../../common/logging/run-kind.js';
import { upstreamFailure } from '../../common/quota/budget-spent.exception.js';
import { LoadGate } from '../../common/quota/load-gate.js';
import { describeError } from '../../common/utils/errors.js';
import { AccountAlts, type PvpAlt } from '../../characters/account-alts.service.js';
import { OtherModePresence } from '../../characters/other-mode.service.js';
import type { CharacterDocument } from '../../characters/entities/character.entity.js';
import type { Env } from '../../config/env.schema.js';
import { Collections } from '../../database/collections.js';
import { MongoService } from '../../database/mongo.service.js';
import type { CharacterSyncInput } from '../../rankwarden/dto/character-sync.dto.js';
import { RankwardenSyncClient } from '../../rankwarden/rankwarden-sync.client.js';
import { HiddenList } from '../../hidden/hidden-list.service.js';
import { CacheService } from '../../redis/cache.service.js';
import { SharedFlight, type Flight } from '../../redis/shared-flight.service.js';
import { RefreshCooldown } from '../../redis/refresh-cooldown.service.js';
import { CharacterLoader, type CharacterRef } from './character.loader.js';
import { coreOf, responseOf, syncPayloadOf, withGameArt } from './character.mapper.js';
import type {
  LastingPart,
  LocalizedPart,
  PvpCharacterResponse,
  RatingsPart,
} from './character.types.js';
import type { CharacterQuery } from './dto/character-query.dto.js';

/**
 * PvP character pages, from Blizzard through Redis.
 *
 * A page is cached in three parts, each fetched only when it is due, so a
 * second language costs 3 requests and a refresh within a day 2 + ladders,
 * rather than all ~10:
 *
 * - `pvp:character:<region>:<realm>:<name>:ratings` — ratings and stats, fresh
 *   for `PVP_CHARACTER_CACHE_TTL_SECONDS`;
 * - `…:<name>:lasting` — render URLs, highest ratings and the PvP history,
 *   fresh for `PVP_CHARACTER_LASTING_TTL_SECONDS`;
 * - `…:<name>:locale:<locale>` — profile, talents and equipment, fresh for
 *   `PVP_CHARACTER_CACHE_TTL_SECONDS`.
 *
 * Each is kept in Redis for `PVP_CHARACTER_STALE_SECONDS` past its freshness,
 * so when the budget is spent an expired page is still served, marked `stale`.
 * Freshness is the part's own `fetchedAt`, not the Redis TTL. `…:<name>:core`,
 * the ratings and lasting parts as one before they were split, is still read
 * in place of either until those keys expire (30 h after the release).
 *
 * A character Blizzard answers 404 for is remembered (`…:<name>:missing`) for
 * `PVP_CHARACTER_MISSING_SECONDS` and answered 404 without asking again.
 *
 * Every time the core part is fetched fresh, the ratings and profile are
 * pushed to Rankwarden before the answer is completed: one attempt, briefly
 * waited on, because each ladder's `previousRating` is read back from
 * Rankwarden afterwards and the sync's write is what sets it. A busy
 * Rankwarden is retried in the background.
 */
@Injectable()
export class PvpCharacterService {
  private readonly logger = new RunLogger(PvpCharacterService.name);
  private readonly ttlMs: number;
  private readonly keepSeconds: number;
  private readonly lastingTtlMs: number;
  private readonly lastingKeepSeconds: number;
  private readonly missingSeconds: number;
  private readonly cooldownSeconds: number;
  private readonly inlineSyncTimeoutMs: number;
  /** Uncached pages this replica loads from Blizzard at once. */
  private readonly loads: LoadGate;

  constructor(
    private readonly loader: CharacterLoader,
    private readonly cache: CacheService,
    private readonly cooldown: RefreshCooldown,
    private readonly sync: RankwardenSyncClient,
    private readonly mongo: MongoService,
    private readonly flights: SharedFlight,
    private readonly hidden: HiddenList,
    private readonly alts: AccountAlts,
    private readonly presence: OtherModePresence,
    config: ConfigService<Env, true>,
  ) {
    const ttlSeconds = config.get('PVP_CHARACTER_CACHE_TTL_SECONDS', { infer: true });
    this.ttlMs = ttlSeconds * 1000;
    const staleSeconds = config.get('PVP_CHARACTER_STALE_SECONDS', { infer: true });
    this.keepSeconds = ttlSeconds + staleSeconds;
    const lastingSeconds = config.get('PVP_CHARACTER_LASTING_TTL_SECONDS', { infer: true });
    this.lastingTtlMs = lastingSeconds * 1000;
    this.lastingKeepSeconds = lastingSeconds + staleSeconds;
    this.missingSeconds = config.get('PVP_CHARACTER_MISSING_SECONDS', { infer: true });
    this.cooldownSeconds = config.get('PVP_CHARACTER_REFRESH_COOLDOWN_SECONDS', { infer: true });
    this.inlineSyncTimeoutMs = config.get('RANKWARDEN_SYNC_INLINE_TIMEOUT_MS', { infer: true });
    this.loads = new LoadGate('PvP character loads', {
      limit: config.get('PVP_CHARACTER_MAX_CONCURRENT_LOADS', { infer: true }),
      waitMs: config.get('PVP_CHARACTER_LOAD_WAIT_MS', { infer: true }),
      maxWaiting: config.get('PVP_CHARACTER_MAX_WAITING_LOADS', { infer: true }),
    });
  }

  async character(query: CharacterQuery): Promise<PvpCharacterResponse> {
    // A hidden player is not there: the same 404, before the cache, Blizzard or
    // a sync are touched.
    const hidden = await this.hidden.current();
    if (hidden.isCharacterHidden(query.region, query.realmSlug, query.characterName)) {
      throw new NotFoundException('No such character');
    }

    // Whether Mythic+ has the character does not depend on the page or its
    // sync, so it is read alongside them. It never throws (a failed read is true).
    const hasPvEData = this.presence.hasMplus(query.region, query.realmSlug, query.characterName);

    const { response, sync } = await this.page(query);

    // Before reading back: the sync's write is what turns the stored rating
    // into `previousRating`, so the answer must see it to be current.
    if (sync) await this.syncBeforeReading(sync);

    const answer = withGameArt(await this.withStandings(response));

    return { ...answer, hasPvEData: await hasPvEData };
  }

  /**
   * Each ladder's rank and previous rating, and the character's account and
   * alts, as Rankwarden holds them. Blizzard's per-ladder endpoint has no rank
   * or previous rating, and all of it moves every hour, so it is read from
   * MongoDB on every answer rather than cached: one indexed lookup by
   * `character_identity`, and one by `character_account` for a linked
   * character. A failed read leaves them null instead of failing the page.
   */
  private async withStandings(response: PvpCharacterResponse): Promise<PvpCharacterResponse> {
    if (response.seasonId === null) return response;

    let stored: Pick<CharacterDocument, 'brackets' | 'accountId'> | null;
    try {
      stored = await this.mongo.collection<CharacterDocument>(Collections.Characters).findOne(
        {
          seasonId: response.seasonId,
          region: response.region,
          characterId: response.character.id,
        },
        {
          projection: Object.fromEntries([
            ['_id', 0],
            ['accountId', 1],
            ...response.brackets.flatMap(({ bracket }) => [
              [`brackets.${bracket}.rank`, 1],
              [`brackets.${bracket}.previousRating`, 1],
            ]),
          ]),
        },
      );
    } catch (error) {
      this.logger.warn(`Ranks of ${response.character.name} not read: ${describeError(error)}`);
      return response;
    }

    const accountId = stored?.accountId ?? null;
    let alts: PvpAlt[] | undefined;
    if (accountId) {
      try {
        alts = await this.alts.pvp(accountId, {
          region: response.region,
          characterId: response.character.id,
        });
      } catch (error) {
        this.logger.warn(`Alts of ${response.character.name} not read: ${describeError(error)}`);
        alts = [];
      }
    }

    return {
      ...response,
      accountId,
      ...(alts ? { alts } : {}),
      brackets: response.brackets.map((entry) => ({
        ...entry,
        rank: stored?.brackets?.[entry.bracket]?.rank ?? null,
        previousRating: stored?.brackets?.[entry.bracket]?.previousRating ?? null,
      })),
    };
  }

  /**
   * One attempt at the sync, waited on but briefly (`RANKWARDEN_SYNC_INLINE_
   * TIMEOUT_MS`, no 409 retries), so the page reads Rankwarden after it.
   *
   * A busy Rankwarden (409: the sweep owns the documents) has written nothing,
   * so it is retried in the background with the usual backoff, and this answer
   * shows the standings as they were. Anything else is not retried: a timeout
   * may still have landed, and writing again would make the previous rating
   * the new one.
   */
  private async syncBeforeReading(sync: PendingSync): Promise<void> {
    const outcome = await withRunId(RunKind.Sync, () =>
      this.sync.pushPvpCharacter(sync.payload, {
        retries: 0,
        timeoutMs: this.inlineSyncTimeoutMs,
      }),
    );

    this.logger.debug(`Sync ${sync.id}: ${outcome.status}`);
    if (outcome.status === 'busy') this.retryAfterResponse(sync);
  }

  private async page(
    query: CharacterQuery,
  ): Promise<{ response: PvpCharacterResponse; sync: PendingSync | null }> {
    const ref: CharacterRef = {
      region: query.region,
      realmSlug: query.realmSlug,
      characterName: query.characterName,
    };
    const id = `${ref.region}:${ref.realmSlug}:${ref.characterName}`;
    const ratingsKey = `pvp:character:${id}:ratings`;
    const lastingKey = `pvp:character:${id}:lasting`;
    const localizedKey = `pvp:character:${id}:locale:${query.locale}`;
    const legacyCoreKey = `pvp:character:${id}:core`;
    const missingKey = `pvp:character:${id}:missing`;

    const [storedRatings, storedLasting, cachedLocalized, legacyCore, missing] =
      (await this.cache.getMany<unknown>([
        ratingsKey,
        lastingKey,
        localizedKey,
        legacyCoreKey,
        missingKey,
      ])) as [
        RatingsPart | null,
        LastingPart | null,
        LocalizedPart | null,
        (RatingsPart & LastingPart) | null,
        unknown,
      ];
    // A page cached before the split holds both parts in one value.
    const cachedRatings = storedRatings ?? legacyCore;
    const cachedLasting = storedLasting ?? legacyCore;

    const forced =
      query.forceRefresh &&
      (await this.cooldown.claim(`pvp:character:${id}`, this.cooldownSeconds));
    const needRatings = forced || !this.isFresh(cachedRatings, this.ttlMs);
    const needLasting = forced || !this.isFresh(cachedLasting, this.lastingTtlMs);
    const needLocalized = forced || !this.isFresh(cachedLocalized, this.ttlMs);

    if (!needRatings && !needLasting && !needLocalized) {
      return {
        response: responseOf(
          ref.region,
          coreOf(cachedRatings!, cachedLasting!),
          cachedLocalized!,
          false,
        ),
        sync: null,
      };
    }

    // Blizzard said 404 within PVP_CHARACTER_MISSING_SECONDS: no need to ask again.
    if (missing !== null && !forced) throw new NotFoundException('No such character');

    // One load of the parts needed across every replica: the same new page asked
    // on two replicas at once is fetched, and pushed to Rankwarden, once.
    const flightKey = [
      `pvp:character:${id}`,
      ...(needRatings ? ['ratings'] : []),
      ...(needLasting ? ['lasting'] : []),
      ...(needLocalized ? [`locale:${query.locale}`] : []),
    ].join(':');
    let flight: Flight<Page | null>;

    try {
      flight = await this.flights.run(
        flightKey,
        async () => {
          // Only the replica that loads takes a slot; a full gate is answered
          // like a spent budget, by `fallback` below.
          const loaded = await this.loads.run(() =>
            this.loader.load(ref, {
              ratings: needRatings,
              lasting: needLasting,
              locale: needLocalized ? query.locale : null,
            }),
          );
          if (!loaded) {
            await this.cache.set(missingKey, true, this.missingSeconds);
            return null;
          }

          // Stored before the flight ends, so a replica waiting on it finds them.
          const fresh = new Map<string, unknown>();
          if (loaded.ratings) fresh.set(ratingsKey, loaded.ratings);
          if (loaded.localized) fresh.set(localizedKey, loaded.localized);
          await Promise.all([
            this.cache.setMany(fresh, this.keepSeconds),
            loaded.lasting && this.cache.set(lastingKey, loaded.lasting, this.lastingKeepSeconds),
            // A forced load past an earlier 404: the character exists now.
            missing !== null && this.cache.delete(missingKey),
          ]);

          return {
            ratings: loaded.ratings ?? cachedRatings!,
            lasting: loaded.lasting ?? cachedLasting!,
            localized: loaded.localized ?? cachedLocalized!,
          };
        },
        async () => {
          const [ratings, lasting, localized] = (await this.cache.getMany<unknown>([
            ratingsKey,
            lastingKey,
            localizedKey,
          ])) as [RatingsPart | null, LastingPart | null, LocalizedPart | null];
          const done =
            (!needRatings || newerThan(ratings, cachedRatings)) &&
            (!needLasting || newerThan(lasting, cachedLasting)) &&
            (!needLocalized || newerThan(localized, cachedLocalized));
          const page = {
            ratings: ratings ?? cachedRatings,
            lasting: lasting ?? cachedLasting,
            localized: localized ?? cachedLocalized,
          };

          return done && page.ratings && page.lasting && page.localized ? (page as Page) : null;
        },
      );
    } catch (error) {
      return {
        response: this.fallback(ref, cachedRatings, cachedLasting, cachedLocalized, error),
        sync: null,
      };
    }

    if (!flight.value) throw new NotFoundException('No such character');
    const { ratings, lasting, localized } = flight.value;
    const core = coreOf(ratings, lasting);

    // Fresh ratings are what Rankwarden is told about, by the one caller that
    // fetched them; cached ratings were pushed when they were fetched.
    const payload =
      needRatings && flight.loaded ? syncPayloadOf(ref.region, core, localized) : null;

    return {
      response: responseOf(ref.region, core, localized, false),
      sync: payload ? { id: `${ref.region}/${ref.realmSlug}/${ref.characterName}`, payload } : null,
    };
  }

  private isFresh(part: { fetchedAt: string } | null, ttlMs: number): boolean {
    return part !== null && Date.now() - Date.parse(part.fetchedAt) < ttlMs;
  }

  /**
   * Blizzard could not be asked: the expired page if every part is still
   * kept, otherwise 503 for a spent budget or a full load gate, and 502 for
   * anything else.
   */
  private fallback(
    ref: CharacterRef,
    ratings: RatingsPart | null,
    lasting: LastingPart | null,
    localized: LocalizedPart | null,
    error: unknown,
  ): PvpCharacterResponse {
    const id = `${ref.region}/${ref.realmSlug}/${ref.characterName}`;

    if (ratings && lasting && localized) {
      this.logger.warn(`Serving ${id} stale: ${describeError(error)}`);
      return responseOf(ref.region, coreOf(ratings, lasting), localized, true);
    }

    const failure = upstreamFailure('Blizzard', 'this character', error);
    this.logger.warn(`No page for ${id}: ${failure.reason}`);
    throw failure.exception;
  }

  /**
   * Retries a sync Rankwarden was too busy for, with the full backoff. Started
   * on the next turn of the event loop, after the response is on its way; the
   * sync client never throws.
   */
  private retryAfterResponse(sync: PendingSync): void {
    afterResponse(
      RunKind.Sync,
      async () => {
        const outcome = await this.sync.pushPvpCharacter(sync.payload);
        this.logger.debug(`Sync ${sync.id} retried: ${outcome.status}`);
      },
      (error) => this.logger.warn(`Sync ${sync.id} not retried: ${describeError(error)}`),
    );
  }
}

/** Every part of a page. */
interface Page {
  ratings: RatingsPart;
  lasting: LastingPart;
  localized: LocalizedPart;
}

/** A part stored after the one this caller found: another caller's fresh load. */
function newerThan(
  part: { fetchedAt: string } | null,
  seen: { fetchedAt: string } | null,
): boolean {
  return (
    part !== null && (seen === null || Date.parse(part.fetchedAt) > Date.parse(seen.fetchedAt))
  );
}

/** Fresh ratings this answer has to hand to Rankwarden. */
interface PendingSync {
  /** `region/realm/name`, for log lines. */
  id: string;
  payload: CharacterSyncInput;
}
