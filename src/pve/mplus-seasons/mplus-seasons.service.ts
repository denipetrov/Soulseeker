import { Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { RunLogger } from '@denipetrov/spirit-link/logging';

import type { Env } from '../../config/env.schema.js';
import { Collections } from '../../database/collections.js';
import { describeError } from '../../common/utils/errors.js';
import { MongoService } from '../../database/mongo.service.js';
import { RaiderIoMythicPlusApi } from '../../raiderio/mythic-plus.api.js';
import { CacheService } from '../../redis/cache.service.js';
import { endDates, isoDates, newestFirst } from '../../seasons/pve-catalogue.service.js';
import type {
  MplusAffix,
  MplusDungeon,
  MplusRegionCutoffs,
  MplusScoreColor,
  MplusSeason,
  MplusSeasonSummariesResponse,
  MplusSeasonsResponse,
} from './mplus-seasons.types.js';

/**
 * The answer's key in Redis, under the cache prefix: one value for every
 * replica. Not `pve:mplus-seasons`, which is the catalogue's slim season list
 * (`PveCatalogue`): sharing it would serve each the other's shape.
 */
export const MPLUS_SEASON_LIST_CACHE_KEY = 'pve:mplus-season-list:v3';

/** One season's score colours from Raider.io: `pve:mplus-score-colors:season-mn-2`. */
export const scoreColorsCacheKey = (season: string) => `pve:mplus-score-colors:${season}`;
/** A running season's colours move as scores climb: read again daily. */
const LIVE_SCORE_COLORS_TTL_SECONDS = 86_400;
/** A finished season's are settled. */
const PAST_SCORE_COLORS_TTL_SECONDS = 30 * 86_400;
/** After a failed read: tried again within the hour, not on every request. */
const FAILED_SCORE_COLORS_TTL_SECONDS = 3_600;

/** What Redis holds per season: `colors` null when Raider.io had none. */
interface StoredScoreColors {
  colors: MplusScoreColor[] | null;
}

interface StoredCutoffs extends Omit<MplusRegionCutoffs, 'updatedAt'> {
  updatedAt: Date | null;
}

interface SeasonDocument {
  slug: string;
  name: string;
  shortName?: string | null;
  expansionId: number;
  blizzardSeasonId?: number | null;
  starts?: Record<string, Date>;
  ends?: Record<string, Date>;
  dungeonIds?: number[];
  cutoffs?: Record<string, StoredCutoffs>;
}

const DUNGEON_PROJECTION = {
  _id: 0,
  id: 1,
  slug: 1,
  name: 1,
  shortName: 1,
  challengeModeId: 1,
  keystoneTimerSeconds: 1,
  iconUrl: 1,
  backgroundImageUrl: 1,
  expansionIds: 1,
} as const;

const missingDungeon = (id: number): MplusDungeon => ({
  id,
  slug: null,
  name: null,
  shortName: null,
  challengeModeId: null,
  keystoneTimerSeconds: null,
  iconUrl: null,
  backgroundImageUrl: null,
  expansionIds: [],
});

/**
 * Every Mythic+ season Rankwarden catalogues, each with its dungeons and
 * cutoffs, and every affix: three small collections, read whole.
 *
 * - **Seasons** from `mplus_seasons`, newest first, without the archive marker
 *   (Rankwarden's bookkeeping). The `2030-01-01` end of a running season is
 *   null, as on `GET /pve/raids`.
 * - **Dungeons** from `mplus_dungeons`, in place of each season's `dungeonIds`,
 *   in the season's order. A dungeon runs in several seasons, so it is
 *   repeated in each; the answer stays ~95 KB before compression.
 * - **Cutoffs** per region as stored, less the fetch bookkeeping (`fetchedAt`,
 *   `attempts`, `finalised`).
 * - **Affixes** from `mplus_affixes`, by id. They are not linked to seasons.
 * - **`hasArchivedData`** from the archive collections themselves, not the
 *   season's marker: a season is listed by `mplus_archive_characters` or
 *   `mplus_archive_runs` once it has a document there, so one archived in part
 *   counts and one recorded with no rows does not.
 *
 * The whole answer is one value in Redis, filled on demand and kept for
 * `MPLUS_SEASONS_CACHE_TTL_SECONDS`: the cutoffs of a live season move with
 * every Rankwarden pass.
 *
 * - **`scoreColors`** from Raider.io (`mythic-plus/score-tiers`), only on
 *   `GET /pve/mplus-seasons` (`list`, not with `details=none`) and
 *   `GET /pve/mplus-seasons/:season` (`one`), never on the boards' reads (`seasons`,
 *   `dungeon`). One value per season in Redis
 *   (`pve:mplus-score-colors:<slug>`): a day for a running season, 30 days for
 *   a finished one, an hour after a failure, which answers null. A cold cache
 *   costs one Raider.io request per catalogued season.
 */
@Injectable()
export class MplusSeasonsService {
  private readonly cacheTtlSeconds: number;

  private readonly logger = new RunLogger(MplusSeasonsService.name);
  /** Score colours being read on this replica, by season: one request each. */
  private readonly colorReads = new Map<string, Promise<MplusScoreColor[] | null>>();

  constructor(
    private readonly mongo: MongoService,
    private readonly cache: CacheService,
    private readonly mythicPlus: RaiderIoMythicPlusApi,
    config: ConfigService<Env, true>,
  ) {
    this.cacheTtlSeconds = config.get('MPLUS_SEASONS_CACHE_TTL_SECONDS', { infer: true });
  }

  async seasons(): Promise<MplusSeasonsResponse> {
    const response = await this.cache.getOrLoad(
      MPLUS_SEASON_LIST_CACHE_KEY,
      () => this.load(),
      this.cacheTtlSeconds,
    );

    return response!;
  }

  /** `GET /pve/mplus-seasons`: the seasons with their score colours. */
  async list(): Promise<MplusSeasonsResponse> {
    const response = await this.seasons();
    const colors = await Promise.all(response.seasons.map((season) => this.scoreColors(season)));

    return {
      ...response,
      seasons: response.seasons.map((season, index) => ({
        ...season,
        scoreColors: colors[index] ?? null,
      })),
    };
  }

  /** `GET /pve/mplus-seasons?details=none`: the list without cutoffs and score colours. */
  async summaries(): Promise<MplusSeasonSummariesResponse> {
    const { seasons, affixes } = await this.seasons();

    return {
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      seasons: seasons.map(({ cutoffs, scoreColors, ...summary }) => summary),
      affixes,
    };
  }

  /** `GET /pve/mplus-seasons/:season`: one season in full, or a 404. */
  async one(slug: string): Promise<MplusSeason> {
    const season = (await this.seasons()).seasons.find((entry) => entry.slug === slug);
    if (!season) throw new NotFoundException({ message: `No Mythic+ season ${slug}` });

    return { ...season, scoreColors: await this.scoreColors(season) };
  }

  /** A season's score colours, from Redis or else Raider.io; null when there are none. */
  private async scoreColors(season: MplusSeason): Promise<MplusScoreColor[] | null> {
    const key = scoreColorsCacheKey(season.slug);
    const stored = await this.cache.get<StoredScoreColors>(key);
    if (stored) return stored.colors;

    let read = this.colorReads.get(season.slug);
    if (!read) {
      read = this.readScoreColors(season, key).finally(() => this.colorReads.delete(season.slug));
      this.colorReads.set(season.slug, read);
    }
    return read;
  }

  private async readScoreColors(
    season: MplusSeason,
    key: string,
  ): Promise<MplusScoreColor[] | null> {
    const live = Object.values(season.ends).some((end) => end === null);
    let colors: MplusScoreColor[] | null;
    let ttl = live ? LIVE_SCORE_COLORS_TTL_SECONDS : PAST_SCORE_COLORS_TTL_SECONDS;
    try {
      const tiers = await this.mythicPlus.getScoreTiers(season.slug);
      colors =
        tiers && tiers.length > 0
          ? tiers
              .map((tier) => ({ score: tier.score, color: tier.rgbHex.toLowerCase() }))
              .sort((a, b) => b.score - a.score)
          : null;
    } catch (error) {
      this.logger.warn(`Score colours of ${season.slug} not read: ${describeError(error)}`);
      colors = null;
      ttl = FAILED_SCORE_COLORS_TTL_SECONDS;
    }
    await this.cache.set(key, { colors } satisfies StoredScoreColors, ttl);

    return colors;
  }

  /**
   * A dungeon of a season, by slug, or a 404: the check every board filtered
   * to one dungeon makes, so a dungeon the season does not run is refused alike.
   */
  async dungeon(season: string, slug: string): Promise<MplusDungeon> {
    const { seasons } = await this.seasons();
    const dungeon = seasons
      .find((entry) => entry.slug === season)
      ?.dungeons.find((entry) => entry.slug === slug);
    if (!dungeon) {
      throw new NotFoundException({ message: `No dungeon ${slug} in ${season}` });
    }

    return dungeon;
  }

  /**
   * The slugs with at least one archived character or run. Both archives lead
   * their indexes with `season`, so each `distinct` steps from season to
   * season in the index without reading the rows.
   */
  private async archivedSeasons(): Promise<Set<string>> {
    const slugs = await Promise.all(
      [Collections.MplusArchiveCharacters, Collections.MplusArchiveRuns].map((collection) =>
        this.mongo.collection<{ season: string }>(collection).distinct('season'),
      ),
    );

    return new Set(slugs.flat());
  }

  private async load(): Promise<MplusSeasonsResponse> {
    const [seasons, dungeons, affixes, archived] = await Promise.all([
      this.mongo
        .collection<SeasonDocument>(Collections.MplusSeasons)
        .find(
          {},
          {
            projection: {
              _id: 0,
              slug: 1,
              name: 1,
              shortName: 1,
              expansionId: 1,
              blizzardSeasonId: 1,
              starts: 1,
              ends: 1,
              dungeonIds: 1,
              cutoffs: 1,
            },
          },
        )
        .toArray(),
      this.mongo
        .collection<MplusDungeon>(Collections.MplusDungeons)
        .find({}, { projection: DUNGEON_PROJECTION })
        .toArray(),
      this.mongo
        .collection<MplusAffix>(Collections.MplusAffixes)
        .find({}, { projection: { _id: 0, id: 1, name: 1, slug: 1, description: 1, icon: 1 } })
        .sort({ id: 1 })
        .toArray(),
      this.archivedSeasons(),
    ]);

    const dungeonById = new Map(dungeons.map((dungeon) => [dungeon.id, dungeon]));

    return {
      seasons: seasons.sort(newestFirst).map((season) => ({
        slug: season.slug,
        name: season.name,
        shortName: season.shortName ?? null,
        expansionId: season.expansionId,
        blizzardSeasonId: season.blizzardSeasonId ?? null,
        starts: isoDates(season.starts),
        ends: endDates(season.ends),
        dungeons: (season.dungeonIds ?? []).map((id) => dungeonById.get(id) ?? missingDungeon(id)),
        cutoffs: Object.fromEntries(
          Object.entries(season.cutoffs ?? {}).map(([region, cutoff]) => [
            region,
            {
              status: cutoff.status,
              updatedAt: cutoff.updatedAt ? new Date(cutoff.updatedAt).toISOString() : null,
              keystones: cutoff.keystones ?? {},
              quantiles: cutoff.quantiles ?? {},
            },
          ]),
        ),
        hasArchivedData: archived.has(season.slug),
        // Added on `GET /pve/mplus-seasons` only (`list`).
        scoreColors: null,
      })),
      affixes: affixes.map((affix) => ({
        id: affix.id,
        name: affix.name,
        slug: affix.slug ?? null,
        description: affix.description ?? null,
        icon: affix.icon ?? null,
      })),
    };
  }
}
