import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { RunLogger } from '@denipetrov/spirit-link/logging';

import { DEFAULT_LOCALE, isRegion } from '../../blizzard/blizzard.constants.js';
import { ProfileApi } from '../../blizzard/profile.api.js';
import {
  mplusCharacterKey,
  type MplusCharacterDocument,
} from '../../characters/entities/mplus-character.entity.js';
import { AccountAlts, type MplusAlt } from '../../characters/account-alts.service.js';
import { OtherModePresence } from '../../characters/other-mode.service.js';
import { afterResponse } from '../../common/logging/after-response.js';
import { RunKind } from '../../common/logging/run-kind.js';
import { upstreamFailure } from '../../common/quota/budget-spent.exception.js';
import { describeError } from '../../common/utils/errors.js';
import { startEarly } from '../../common/utils/start-early.js';
import type { Env } from '../../config/env.schema.js';
import { Collections } from '../../database/collections.js';
import { MongoService } from '../../database/mongo.service.js';
import { RaiderIoCharacterApi } from '../../raiderio/character.api.js';
import type { RaiderIoCharacterPayload } from '../../raiderio/schemas/character-profile.schema.js';
import { RankwardenSyncClient } from '../../rankwarden/rankwarden-sync.client.js';
import { HiddenList } from '../../hidden/hidden-list.service.js';
import { CacheService } from '../../redis/cache.service.js';
import { RefreshCooldown } from '../../redis/refresh-cooldown.service.js';
import { SharedFlight, type Flight } from '../../redis/shared-flight.service.js';
import { CurrentSeasons } from '../../seasons/current-seasons.service.js';
import { bossIconKey, type BossIconMap } from '../../seasons/boss-icons.store.js';
import {
  PveCatalogue,
  currentExpansionRaidsOf,
  type CatalogueMplusSeason,
  type CatalogueRaid,
} from '../../seasons/pve-catalogue.service.js';
import {
  bossesPartOf,
  fullFields,
  fullPartOf,
  hasEmbellishment,
  raidFields,
  raidPartOf,
  responseOf,
  seasonFields,
  seasonPartOf,
  syncPayloadOf,
  type AnswerExtras,
  type AnswerParts,
  withEmbellishments,
} from './character.mapper.js';
import type { BossesPart, FullPart, PveCharacterResponse } from './character.types.js';
import type { PveCharacterQuery } from './dto/character-query.dto.js';

type PartName = keyof AnswerParts;

/**
 * PvE character pages, from Raider.io, with per-boss kills from Blizzard,
 * through Redis.
 *
 * Each answer is built from cached parts, so a widget asking for one raid or
 * one season does not pay for the whole page, and the whole page does not
 * pay for a widget:
 *
 * - `pve:character:<region>:<realm>:<name>:full` — every Raider.io field;
 * - `…:raid:<slug>` — one raid's progression and AOTC / Cutting Edge dates;
 * - `…:season:<slug>` — one Mythic+ season's scores;
 * - `…:bosses` — per-boss kills of every catalogue raid, from one Blizzard
 *   request, for the whole page and every raid widget.
 *
 * The Raider.io parts missing or expired are fetched together, in one request
 * with all their fields, alongside the Blizzard one. A part is fresh for
 * `PVE_CHARACTER_CACHE_TTL_SECONDS` and kept `PVE_CHARACTER_STALE_SECONDS`
 * longer, to serve stale when a budget is spent. Bosses are extra: when
 * Blizzard fails, the kept copy or null is served and the page still answers.
 *
 * Every time the whole page is fetched fresh, the current season's best runs
 * are pushed to Rankwarden once the response has gone. Alongside that fetch,
 * the score Rankwarden held until then is read from `mplus_characters`, and
 * answered as `previousMythicScore`.
 */
@Injectable()
export class PveCharacterService {
  private readonly logger = new RunLogger(PveCharacterService.name);
  private readonly ttlMs: number;
  private readonly keepSeconds: number;
  private readonly cooldownSeconds: number;

  constructor(
    private readonly raiderIo: RaiderIoCharacterApi,
    private readonly profiles: ProfileApi,
    private readonly catalogue: PveCatalogue,
    private readonly cache: CacheService,
    private readonly cooldown: RefreshCooldown,
    private readonly sync: RankwardenSyncClient,
    private readonly mongo: MongoService,
    private readonly currentSeasons: CurrentSeasons,
    private readonly flights: SharedFlight,
    private readonly hidden: HiddenList,
    private readonly alts: AccountAlts,
    private readonly presence: OtherModePresence,
    config: ConfigService<Env, true>,
  ) {
    const ttlSeconds = config.get('PVE_CHARACTER_CACHE_TTL_SECONDS', { infer: true });
    this.ttlMs = ttlSeconds * 1000;
    this.keepSeconds = ttlSeconds + config.get('PVE_CHARACTER_STALE_SECONDS', { infer: true });
    this.cooldownSeconds = config.get('PVE_CHARACTER_REFRESH_COOLDOWN_SECONDS', { infer: true });
  }

  async character(query: PveCharacterQuery): Promise<PveCharacterResponse> {
    // A hidden player is not there: the same 404, before the cache, Raider.io,
    // Blizzard or a sync are touched.
    // The catalogue is read once for the whole answer (the slug check, the
    // current raids, the seasons and the boss icons), alongside the hidden list.
    const catalogue = startEarly(this.catalogueOf());
    const hidden = await this.hidden.current();
    if (hidden.isCharacterHidden(query.region, query.realmSlug, query.characterName)) {
      throw new NotFoundException('No such character');
    }

    const known = await catalogue;
    assertKnownSlugs(query, known);

    // Read alongside the page: whether PvP has the character (every answer), and
    // the account and its alts (the whole page).
    const whole = !query.raidProgression && !query.mplusSeasonScore;
    const [page, hasPvPData, account] = await Promise.all([
      this.page(query, known),
      this.presence.hasPvp(query.region, query.realmSlug, query.characterName),
      whole ? this.account(query) : Promise.resolve(null),
    ]);
    if (!account) return { ...page, hasPvPData };

    return {
      ...page,
      hasPvPData,
      accountId: account.accountId,
      ...(account.alts ? { alts: account.alts } : {}),
    };
  }

  /**
   * The character's account on the region's current Mythic+ board, and its
   * alts. Read on every answer, never cached; a failed read is no account.
   */
  private async account(
    query: PveCharacterQuery,
  ): Promise<{ accountId: string | null; alts: MplusAlt[] | null }> {
    try {
      return await this.alts.mplus(query.region, query.realmSlug, query.characterName);
    } catch (error) {
      this.logger.warn(
        `Account of ${query.region}/${query.realmSlug}/${query.characterName} not read: ` +
          describeError(error),
      );
      return { accountId: null, alts: null };
    }
  }

  /** The raids (each boss with its icon) and the Mythic+ seasons, read together. */
  private async catalogueOf(): Promise<CatalogueSnapshot> {
    const [raids, mplusSeasons] = await Promise.all([
      this.catalogue.raids(),
      this.catalogue.mplusSeasons(),
    ]);

    return { raids, mplusSeasons };
  }

  private async page(
    query: PveCharacterQuery,
    known: CatalogueSnapshot,
  ): Promise<PveCharacterResponse> {
    const id = `${query.region}:${query.realmSlug}:${query.characterName}`;
    const keys: Partial<Record<PartName, string>> = {};
    if (query.raidProgression) keys.raid = `pve:character:${id}:raid:${query.raidProgression}`;
    if (query.mplusSeasonScore) {
      keys.season = `pve:character:${id}:season:${query.mplusSeasonScore}`;
    }
    if (!keys.raid && !keys.season) keys.full = `pve:character:${id}:full`;
    const bossesKey = `pve:character:${id}:bosses`;

    const currentRaids = currentExpansionRaidsOf(known.raids, Date.now()).map((raid) => raid.slug);
    const bossRaids = keys.full
      ? currentRaids
      : query.raidProgression
        ? [query.raidProgression]
        : [];

    const names = Object.keys(keys) as PartName[];
    const values = await this.cache.getMany<AnswerParts[PartName] | BossesPart>([
      ...names.map((name) => keys[name]!),
      bossesKey,
    ]);
    const cached: AnswerParts = Object.fromEntries(
      names.flatMap((name, i) => (values[i] ? [[name, values[i]]] : [])),
    );
    const cachedBosses = (values[names.length] as BossesPart | null) ?? null;

    const forced =
      query.forceRefresh &&
      (await this.cooldown.claim(`pve:character:${id}`, this.cooldownSeconds));
    const missing = names.filter((name) => forced || !this.isFresh(cached[name]));

    // Blizzard has no China, and a season-only answer shows no bosses.
    const bosses =
      bossRaids.length > 0 && isRegion(query.region)
        ? this.bosses(query, bossesKey, cachedBosses, forced, known.raids)
        : Promise.resolve(null);
    const extras = async (): Promise<AnswerExtras> => ({
      mplusSeasons: known.mplusSeasons,
      bossRaids,
      bosses: await bosses,
      bossIcons: bossRaids.length > 0 ? bossIconsOf(known.raids) : {},
    });

    if (missing.length === 0) {
      return responseOf(query.region, query.realmSlug, cached, await extras(), false);
    }

    const fields = missing.flatMap((name) =>
      name === 'full'
        ? fullFields(currentRaids)
        : name === 'raid'
          ? raidFields(query.raidProgression!)
          : seasonFields(query.mplusSeasonScore!),
    );

    // One Raider.io request for these parts across every replica: the same new
    // page asked on two replicas at once is fetched, and pushed, once.
    let flight: Flight<Fetched | null>;
    try {
      flight = await this.flights.run<Fetched | null>(
        `pve:character:${id}|${fields.join(',')}`,
        async () => {
          const fetchedAt = new Date();
          // The score before the push this fetch leads to, in parallel with Raider.io.
          const [payload, stored] = await Promise.all([
            this.raiderIo.getProfile(query.region, query.realmSlug, query.characterName, fields),
            missing.includes('full') ? this.storedScore(query) : Promise.resolve(null),
          ]);
          if (!payload) return null;

          const fresh: AnswerParts = {};
          if (missing.includes('full')) {
            fresh.full = await this.embellished(
              query,
              fullPartOf(payload, fetchedAt, previousScoreOf(stored, payload)),
            );
          }
          if (missing.includes('raid')) {
            fresh.raid = raidPartOf(payload, query.raidProgression!, fetchedAt);
          }
          if (missing.includes('season')) fresh.season = seasonPartOf(payload, fetchedAt);

          // Stored before the flight ends, so a replica waiting on it finds them.
          await this.cache.setMany(
            new Map(missing.map((name) => [keys[name]!, fresh[name]])),
            this.keepSeconds,
          );

          return { fresh, payload };
        },
        async () => {
          const stored = await this.cache.getMany<AnswerParts[PartName]>(
            missing.map((name) => keys[name]!),
          );
          if (!missing.every((name, i) => newerThan(stored[i], cached[name]))) return null;

          return {
            fresh: Object.fromEntries(missing.map((name, i) => [name, stored[i]])) as AnswerParts,
            payload: null,
          };
        },
      );
    } catch (error) {
      return this.fallback(query, names, cached, await extras(), error);
    }

    if (!flight.value) throw new NotFoundException('No such character');
    const { fresh, payload } = flight.value;

    // Only the caller that fetched the page pushes it: a second push would rotate
    // Rankwarden's `previousMythicScore` again.
    if (fresh.full && flight.loaded && payload) this.pushAfterResponse(query, payload);

    return responseOf(
      query.region,
      query.realmSlug,
      { ...cached, ...fresh },
      await extras(),
      false,
    );
  }

  /**
   * The character's score in Rankwarden for the region's current season, as it
   * stands before this page's push. Never fails the page: on an error, null.
   */
  private async storedScore(
    query: PveCharacterQuery,
  ): Promise<{ season: string; score: number } | null> {
    try {
      const season = (await this.currentSeasons.mplusSeasons()).find(
        (state) => state.region === query.region,
      )?.season;
      if (!season) return null;

      const doc = await this.mongo
        .collection<MplusCharacterDocument>(Collections.MplusCharacters)
        .findOne(
          { season, key: mplusCharacterKey(query.region, query.realmSlug, query.characterName) },
          { projection: { _id: 0, mythicScore: 1 } },
        );

      return doc ? { season, score: doc.mythicScore } : null;
    } catch (error) {
      this.logger.warn(
        `Stored score of ${query.region}/${query.realmSlug}/${query.characterName} not read: ` +
          describeError(error),
      );
      return null;
    }
  }

  /**
   * The page with each piece's embellishment. Raider.io says which pieces have
   * one but not its effect, so a character wearing one costs a Blizzard request
   * for the gear. Never fails the page: without it the effect is null.
   */
  private async embellished(query: PveCharacterQuery, part: FullPart): Promise<FullPart> {
    if (!hasEmbellishment(part) || !isRegion(query.region)) return withEmbellishments(part, null);

    try {
      return withEmbellishments(
        part,
        await this.profiles.getEquipment(
          query.region,
          query.realmSlug,
          query.characterName,
          DEFAULT_LOCALE,
        ),
      );
    } catch (error) {
      this.logger.warn(
        `Embellishments of ${query.region}/${query.realmSlug}/${query.characterName} not read: ` +
          describeError(error),
      );
      return withEmbellishments(part, null);
    }
  }

  private isFresh(part: { fetchedAt: string } | undefined | null): boolean {
    return (
      part !== undefined && part !== null && Date.now() - Date.parse(part.fetchedAt) < this.ttlMs
    );
  }

  /**
   * Per-boss kills of every catalogue raid: the cached copy while fresh,
   * otherwise one Blizzard request. Never fails the page: on a failure the kept
   * copy is served however old, or null. A character Blizzard does not know has
   * no kills, cached like any other answer so it is not asked again at once.
   */
  private async bosses(
    query: PveCharacterQuery,
    key: string,
    cached: BossesPart | null,
    forced: boolean,
    raids: readonly CatalogueRaid[],
  ): Promise<BossesPart | null> {
    if (!forced && this.isFresh(cached)) return cached;
    if (!isRegion(query.region)) return null;
    const region = query.region;

    try {
      const flight = await this.flights.run(
        key,
        async () => {
          const fetchedAt = new Date();
          // English: bosses are matched to the catalogue by name.
          const payload = await this.profiles.getRaidEncounters(
            region,
            query.realmSlug,
            query.characterName,
            DEFAULT_LOCALE,
          );
          const part = bossesPartOf(payload ?? { expansions: [] }, raids, fetchedAt);
          await this.cache.set(key, part, this.keepSeconds);

          return part;
        },
        async () => {
          const stored = await this.cache.get<BossesPart>(key);
          return newerThan(stored, cached) ? stored : null;
        },
      );

      return flight.value;
    } catch (error) {
      this.logger.warn(
        `Raid bosses of ${query.region}/${query.realmSlug}/${query.characterName} not read: ` +
          describeError(error),
      );
      return cached;
    }
  }

  /**
   * Raider.io could not be asked: the expired parts if every one asked for is
   * still kept, otherwise 503 for a spent budget and 502 for anything else.
   */
  private fallback(
    query: PveCharacterQuery,
    names: PartName[],
    cached: AnswerParts,
    extras: AnswerExtras,
    error: unknown,
  ): PveCharacterResponse {
    const id = `${query.region}/${query.realmSlug}/${query.characterName}`;

    if (names.every((name) => cached[name])) {
      this.logger.warn(`Serving ${id} stale: ${describeError(error)}`);
      return responseOf(query.region, query.realmSlug, cached, extras, true);
    }

    const failure = upstreamFailure('Raider.io', 'this character', error);
    this.logger.warn(`No page for ${id}: ${failure.reason}`);
    throw failure.exception;
  }

  /**
   * Hands the current season's best runs to Rankwarden, on the next turn of the
   * event loop, after the response is on its way. The sync client never throws.
   */
  private pushAfterResponse(query: PveCharacterQuery, payload: RaiderIoCharacterPayload): void {
    const label = `${query.region}/${query.realmSlug}/${query.characterName}`;

    afterResponse(
      RunKind.Sync,
      async () => {
        // `:current:previous` lists the current season first.
        const season = payload.mythic_plus_scores_by_season?.[0]?.season;
        const dungeonIds = season ? (await this.catalogue.mplusSeason(season))?.dungeonIds : null;
        if (!dungeonIds) return;

        const body = syncPayloadOf(query.region, query.realmSlug, payload, dungeonIds);
        if (!body) return;

        const outcome = await this.sync.pushMplusCharacter(body);
        this.logger.debug(`Sync ${label}: ${outcome.status}`);
      },
      (error) => this.logger.warn(`Sync ${label} not sent: ${describeError(error)}`),
    );
  }
}

/** The parts one Raider.io request produced, and the payload to push (only for the caller that fetched it). */
interface Fetched {
  fresh: AnswerParts;
  payload: RaiderIoCharacterPayload | null;
}

/** A part stored after the one this caller found: another caller's fresh load. */
function newerThan(
  part: { fetchedAt: string } | null | undefined,
  seen: { fetchedAt: string } | null | undefined,
): boolean {
  return Boolean(part) && (!seen || Date.parse(part!.fetchedAt) > Date.parse(seen.fetchedAt));
}

/**
 * The stored score, if it is for the season Raider.io now calls current: across
 * a rollover the two would be different seasons, and no comparison.
 */
function previousScoreOf(
  stored: { season: string; score: number } | null,
  payload: RaiderIoCharacterPayload,
): number | null {
  // `:current:previous` lists the current season first.
  const current = payload.mythic_plus_scores_by_season?.[0]?.season;

  return stored && stored.season === current ? stored.score : null;
}

/** What one answer reads of the catalogue, once. */
interface CatalogueSnapshot {
  raids: CatalogueRaid[];
  mplusSeasons: CatalogueMplusSeason[];
}

/** A raid or season the catalogue does not hold is a 400, not a Raider.io request. */
function assertKnownSlugs(query: PveCharacterQuery, known: CatalogueSnapshot): void {
  const issues: { path: string; message: string }[] = [];

  if (query.raidProgression && !known.raids.some((raid) => raid.slug === query.raidProgression)) {
    issues.push({ path: 'raidProgression', message: 'is not a known raid' });
  }
  if (
    query.mplusSeasonScore &&
    !known.mplusSeasons.some((season) => season.slug === query.mplusSeasonScore)
  ) {
    issues.push({ path: 'mplusSeasonScore', message: 'is not a known Mythic+ season' });
  }

  if (issues.length > 0) {
    throw new BadRequestException({ message: 'Invalid character query', issues });
  }
}

/** The bosses' icons as the catalogue's raids carry them, keyed as `BossIcons` keys them. */
function bossIconsOf(raids: readonly CatalogueRaid[]): BossIconMap {
  const icons: BossIconMap = {};
  for (const raid of raids) {
    for (const boss of raid.encounters) {
      if (boss.iconUrl) icons[bossIconKey(raid.slug, boss.slug)] = boss.iconUrl;
    }
  }

  return icons;
}
