import { Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { RunLogger } from '@denipetrov/spirit-link/logging';

import type { Region } from '../../blizzard/blizzard.constants.js';
import type { Env } from '../../config/env.schema.js';
import { Collections, RATING_COLLECTIONS } from '../../database/collections.js';
import { MongoService } from '../../database/mongo.service.js';
import { CacheService } from '../../redis/cache.service.js';
import { CurrentSeasons } from '../../seasons/current-seasons.service.js';
import { regionsOf, type PvpBoard } from '../world.js';
import type { ArchiveSeasonDocument, SeasonStateDocument } from '../entities/season.entity.js';
import {
  buildSeasons,
  cutoffOf,
  indexOf,
  listOf,
  seasonKeyOf,
  unknownBrackets,
} from './pvp-season.mapper.js';
import {
  BRACKET_FAMILIES,
  CORE_BRACKETS,
  type BracketFamily,
  type Cutoff,
  type PvpSeason,
  type PvpSeasonIndex,
  type PvpSeasonsResponse,
  type PvpSeasonSummary,
  type SpecCutoff,
} from './pvp-season.types.js';

/**
 * The keys' version, changed with the shape of what they hold (2: `brackets`),
 * so a replica never reads a value an older one wrote.
 */
const VERSION = 'v2';
/** The list of every region's seasons. */
const INDEX_KEY = `pvp:${VERSION}:seasons`;
/** `GET /pvp/seasons`: every season, its regions side by side. */
const LIST_KEY = `pvp:${VERSION}:season-list`;
/** One region's season with its cutoffs: `pvp:v2:season:eu:42`. */
const seasonCacheKey = (region: Region, seasonId: number) =>
  `pvp:${VERSION}:season:${seasonKeyOf(region, seasonId)}`;

/**
 * The shortest time between two reloads on one replica when the index lags
 * Rankwarden's live seasons (`season_state`), before its TTL is up.
 */
export const PVP_SEASONS_RELOAD_COOLDOWN_MS = 60_000;

/** Finished seasons that have a ladder: not the ones Rankwarden marks `unarchivable`. */
const ARCHIVED_WITH_LADDERS = { unarchivable: { $ne: true } } as const;

const SEASON_PROJECTION = {
  _id: 0,
  region: 1,
  seasonId: 1,
  name: 1,
  startsAt: 1,
  endsAt: 1,
  rewards: 1,
  rewardsFetchedAt: 1,
} as const;

/**
 * PvP seasons and their title cutoffs, live and archived, from Redis.
 *
 * The cache holds one entry per region and season (`pvp:v2:season:<region>:<id>`),
 * so a leaderboard reads exactly the season it shows, about 15 KB, an index
 * of every region's seasons (`pvp:v2:seasons`), and the answer of
 * `GET /pvp/seasons` (`pvp:v2:season-list`). All of them are written
 * together, in one transaction with one TTL (`PVP_SEASONS_CACHE_TTL_SECONDS`,
 * an hour), so they expire together.
 *
 * On a miss both collections are read whole — about 60 documents, less the
 * `unarchivable` seasons (before 27), which have no ladder — and the cache refilled: one load answers every season of every region for the next
 * hour. The index tells a miss from a season that does not exist, so asking
 * for an unknown season costs a Redis read, not a Mongo one.
 *
 * A rollover does not wait for the hour: `CurrentSeasons` (60 s) moves
 * search, favorites and alts to a new season at once, so when a region's live
 * season is not the index's current one, everything is read again, at most
 * once a minute per replica (`PVP_SEASONS_RELOAD_COOLDOWN_MS`). Without it
 * the new season was a 404 and cutoffs, tier lists and hero talents stayed on
 * the old one for up to an hour. A season id a caller asks for triggers it
 * only when it is a live one.
 *
 * Each season's `brackets` (the ladder families with a rated character) are
 * read with it: per region and family, one `findOne` on an index's prefix —
 * `archive_board` (seasonId, region, bracket) for an archived season, the live
 * ratings' `board_order` (seasonId, region) for a live one. About 300 reads
 * a load, each a single index key.
 */
@Injectable()
export class PvpSeasonsService {
  private readonly logger = new RunLogger(PvpSeasonsService.name);
  private readonly ttlSeconds: number;
  /** One reload at a time on this replica. */
  private reloading: Promise<PvpSeason[]> | null = null;
  /** When this replica last reloaded because the index lagged the live seasons. */
  private lagReloadedAt = -Infinity;

  constructor(
    private readonly mongo: MongoService,
    private readonly cache: CacheService,
    private readonly currentSeasons: CurrentSeasons,
    config: ConfigService<Env, true>,
  ) {
    this.ttlSeconds = config.get('PVP_SEASONS_CACHE_TTL_SECONDS', { infer: true });
  }

  /** One region's season with its cutoffs, or null when there is no such season. */
  async season(region: Region, seasonId: number): Promise<PvpSeason | null> {
    const [index, cached] = await this.cache.getMany<PvpSeasonIndex | PvpSeason>([
      INDEX_KEY,
      seasonCacheKey(region, seasonId),
    ]);

    if (cached) return cached as PvpSeason;

    // A warm index that does not list the season: it does not exist, unless
    // it is a live season the index has not caught up with.
    const listed = (index as PvpSeasonIndex | null)?.[region]?.some(
      (summary) => summary.seasonId === seasonId,
    );
    let seasons: PvpSeason[] | null;
    if (index && !listed) {
      if (!(await this.isLive(region, seasonId))) return null;
      seasons = await this.reloadForLag();
      if (!seasons) return null;
    } else {
      seasons = await this.reload();
    }

    return seasons.find((s) => s.region === region && s.seasonId === seasonId) ?? null;
  }

  /** The region's live season, or null when Rankwarden has not recorded one. */
  async currentSeason(region: Region): Promise<PvpSeason | null> {
    const [season] = await this.currentSeasonsOf([region]);

    return season ?? null;
  }

  /**
   * The live season of each region a board covers (cutoffs, tier list, hero
   * talents). On `world`, only the regions on the newest season: at a rollover
   * the others' ladders and cutoffs belong to another season. A 404 when no
   * region has one.
   */
  async boardSeasons(board: PvpBoard): Promise<PvpSeason[]> {
    const found = (await this.currentSeasonsOf(regionsOf(board))).filter(
      (season): season is PvpSeason => season !== null,
    );
    if (found.length === 0) {
      throw new NotFoundException({ message: `No current PvP season recorded for ${board}` });
    }

    const newest = Math.max(...found.map((season) => season.seasonId));

    return found.filter((season) => season.seasonId === newest);
  }

  /**
   * Each region's live season, in the order asked, null where Rankwarden has
   * recorded none: one index read and one read of every season, where asking
   * `currentSeason` per region reads the index once per region.
   */
  async currentSeasonsOf(regions: readonly Region[]): Promise<(PvpSeason | null)[]> {
    const index = await this.index();
    const wanted = regions.map((region) => ({
      region,
      current: (index[region] ?? []).find((summary) => summary.current) ?? null,
    }));

    return this.seasonsAt(
      wanted.map(({ region, current }) =>
        current ? { region, seasonId: current.seasonId } : null,
      ),
    );
  }

  /**
   * One region's seasons with their cutoffs, newest first: one index read and
   * one read of every season.
   */
  async regionSeasons(region: Region): Promise<PvpSeason[]> {
    const summaries = await this.seasons(region);
    const seasons = await this.seasonsAt(
      summaries.map((summary) => ({ region, seasonId: summary.seasonId })),
    );

    return seasons.filter((season): season is PvpSeason => season !== null);
  }

  /**
   * Seasons the index lists, read from Redis in one call; when any has
   * expired, every season is loaded again (as `season` does for one).
   */
  private async seasonsAt(
    wanted: readonly ({ region: Region; seasonId: number } | null)[],
  ): Promise<(PvpSeason | null)[]> {
    const keys = wanted.flatMap((entry) =>
      entry ? [seasonCacheKey(entry.region, entry.seasonId)] : [],
    );
    if (keys.length === 0) return wanted.map(() => null);

    const cached = await this.cache.getMany<PvpSeason>(keys);
    const loaded = cached.every((season) => season !== null) ? null : await this.reload();

    let next = 0;
    return wanted.map((entry) => {
      if (!entry) return null;
      const season = cached[next++];
      if (season) return season;

      return (
        loaded?.find((s) => s.region === entry.region && s.seasonId === entry.seasonId) ?? null
      );
    });
  }

  /** One region's seasons, newest first, without their cutoffs. */
  async seasons(region: Region): Promise<PvpSeasonSummary[]> {
    return (await this.index())[region] ?? [];
  }

  /** Every season, newest first, each region's dates, flags and 3v3 and RBG cutoffs. */
  async list(): Promise<PvpSeasonsResponse> {
    const index = await this.cache.get<PvpSeasonIndex>(INDEX_KEY);
    if (index && (await this.lagsLiveSeasons(index))) {
      const seasons = await this.reloadForLag();
      if (seasons) return listOf(seasons);
    }

    return (await this.cache.get<PvpSeasonsResponse>(LIST_KEY)) ?? listOf(await this.reload());
  }

  /**
   * The cutoff of one ladder in one season, by ladder name: `3v3`, `rbg`,
   * `shuffle-mage-fire`. Null for 2v2, for a season or ladder without one.
   */
  async cutoff(
    region: Region,
    seasonId: number,
    bracket: string,
  ): Promise<Cutoff | SpecCutoff | null> {
    const season = await this.season(region, seasonId);

    return season ? cutoffOf(season, bracket) : null;
  }

  /** The index of every region's seasons, read again first when it lags the live ones. */
  private async index(): Promise<PvpSeasonIndex> {
    const index = await this.cache.get<PvpSeasonIndex>(INDEX_KEY);
    if (!index) return indexOf(await this.reload());
    if (!(await this.lagsLiveSeasons(index))) return index;

    const seasons = await this.reloadForLag();

    return seasons ? indexOf(seasons) : index;
  }

  /** Whether a region's live season, per `season_state`, is not the index's current one. */
  private async lagsLiveSeasons(index: PvpSeasonIndex): Promise<boolean> {
    const live = await this.liveSeasons();

    return live.some(
      ({ region, seasonId }) =>
        !index[region]?.some((summary) => summary.current && summary.seasonId === seasonId),
    );
  }

  private async isLive(region: Region, seasonId: number): Promise<boolean> {
    return (await this.liveSeasons()).some(
      (state) => state.region === region && state.seasonId === seasonId,
    );
  }

  /** The live seasons; none when they cannot be read, so the index answers as it is. */
  private async liveSeasons(): Promise<{ region: Region; seasonId: number }[]> {
    try {
      return await this.currentSeasons.pvpSeasons();
    } catch {
      return [];
    }
  }

  /**
   * A reload because the index lags the live seasons: shares one in flight,
   * else at most once per cooldown on this replica. Null within the cooldown
   * or when the reload fails, so the caller answers what it has.
   */
  private async reloadForLag(): Promise<PvpSeason[] | null> {
    if (!this.reloading) {
      if (Date.now() - this.lagReloadedAt < PVP_SEASONS_RELOAD_COOLDOWN_MS) return null;
      this.lagReloadedAt = Date.now();
    }
    try {
      return await this.reload();
    } catch (error) {
      this.logger.warn(`PvP seasons reload failed: ${(error as Error).message}`);
      return null;
    }
  }

  /** Reads both collections and refills the whole cache. */
  private reload(): Promise<PvpSeason[]> {
    this.reloading ??= this.load().finally(() => {
      this.reloading = null;
    });

    return this.reloading;
  }

  /** `seasons` with the ladder families each has a rated character on. */
  private async withBrackets(seasons: PvpSeason[]): Promise<PvpSeason[]> {
    const archive = this.mongo.collection(Collections.ArchiveEntries);
    const has = async (season: PvpSeason, family: BracketFamily): Promise<boolean> => {
      const where = { seasonId: season.seasonId, region: season.region };
      const found = season.final
        ? await archive.findOne(
            {
              ...where,
              // Spec ladders are `shuffle-mage-fire`: a prefix, read off the index.
              bracket: (CORE_BRACKETS as readonly string[]).includes(family)
                ? family
                : { $regex: `^${family}-` },
            },
            { projection: { _id: 1 } },
          )
        : await this.mongo
            .collection(RATING_COLLECTIONS[family])
            .findOne(where, { projection: { _id: 1 } });
      return found !== null;
    };

    return Promise.all(
      seasons.map(async (season) => {
        const found = await Promise.all(BRACKET_FAMILIES.map((family) => has(season, family)));
        return { ...season, brackets: BRACKET_FAMILIES.filter((_, index) => found[index]) };
      }),
    );
  }

  private async load(): Promise<PvpSeason[]> {
    const [archived, live] = await Promise.all([
      this.mongo
        .collection<ArchiveSeasonDocument>(Collections.ArchiveSeasons)
        // A season Blizzard does not serve (every one before 27) has no ladder, dates or
        // cutoffs: Rankwarden keeps it only for its rewards (`/pvp/season-rewards`).
        .find(ARCHIVED_WITH_LADDERS, { projection: SEASON_PROJECTION })
        .toArray(),
      this.mongo
        .collection<SeasonStateDocument>(Collections.SeasonState)
        .find({}, { projection: SEASON_PROJECTION })
        .toArray(),
    ]);

    const seasons = await this.withBrackets(buildSeasons(archived, live));
    const unknown = unknownBrackets([...archived, ...live]);
    if (unknown.length > 0) {
      this.logger.warn(`Season rewards on brackets not read here, left out: ${unknown.join(', ')}`);
    }
    const entries = new Map<string, unknown>([
      [INDEX_KEY, indexOf(seasons)],
      [LIST_KEY, listOf(seasons)],
    ]);
    for (const season of seasons) {
      entries.set(seasonCacheKey(season.region, season.seasonId), season);
    }

    await this.cache.setMany(entries, this.ttlSeconds);
    this.logger.log(
      `PvP seasons cached: ${seasons.length} seasons (${live.length} live) for ${this.ttlSeconds}s`,
    );

    return seasons;
  }
}
