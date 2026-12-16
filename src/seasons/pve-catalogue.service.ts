import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { RunLogger } from '@denipetrov/spirit-link/logging';

import type { Env } from '../config/env.schema.js';
import { Collections } from '../database/collections.js';
import { MongoService } from '../database/mongo.service.js';
import { RAIDERIO_REGIONS } from '../raiderio/raiderio.constants.js';
import { CacheService } from '../redis/cache.service.js';
import { BossIcons, bossIconKey } from './boss-icons.store.js';
import { CurrentSeasons } from './current-seasons.service.js';

export interface RaidEncounter {
  id: number;
  slug: string;
  name: string;
  /**
   * The boss's icon (its "Mythic: <boss>" achievement's) on Blizzard's render
   * server, 56 px: `https://render.worldofwarcraft.com/us/icons/56/1711328.jpg`.
   * From `BossIcons`, in Redis; null for a boss without one, and for every
   * boss until the first pass has stored them (a minute after the first start).
   */
  iconUrl: string | null;
}

/** A raid as Redis holds it: the bosses without their icons. */
type StoredRaid = Omit<CatalogueRaid, 'encounters'> & {
  encounters: Omit<RaidEncounter, 'iconUrl'>[];
};

/** A raid as the catalogue holds it: `nerubar-palace`, its name and its bosses in order. */
export interface CatalogueRaid {
  slug: string;
  name: string;
  /** `NP`; null where Raider.io gives none. */
  shortName: string | null;
  /** Raider.io's expansion id: 10 = The War Within, 11 = Midnight. */
  expansionId: number;
  /**
   * As Raider.io names it: an icon name (`inv_1215_raid_achievement_kithix`) or,
   * on some raids, a numeric file id (`8039569`). Null on every raid before
   * Battle for Azeroth.
   */
  icon: string | null;
  /** When the raid opened, per region (`us`, `eu`, `tw`, `kr`, `cn`), ISO 8601. */
  starts: Partial<Record<string, string>>;
  /**
   * When it closes or closed, per region: a past date, an announced future
   * one, or null when Raider.io has none yet (its `2030-01-01` placeholder).
   * Whether a raid is open is decided when asked (`isOpen`), not from this alone.
   */
  ends: Partial<Record<string, string | null>>;
  encounters: RaidEncounter[];
}

/**
 * The lowest score in a region's top 0.1% and top 1% of a season, from
 * Raider.io's cutoffs as Rankwarden stores them. Null where none is recorded.
 */
export interface TopPercentCutoffs {
  p999: number | null;
  p990: number | null;
}

/** A Mythic+ season as the catalogue holds it: `season-mn-2`, its name and its dungeons. */
export interface CatalogueMplusSeason {
  slug: string;
  name: string;
  /** Raider.io dungeon ids, as `mplus_dungeons.id`. */
  dungeonIds: number[];
  expansionId: number;
  /** By region. They move through a live season; Rankwarden re-reads them every M+ pass. */
  cutoffs: Partial<Record<string, TopPercentCutoffs>>;
  /**
   * The score the season's Keystone Master achievement takes (2000 in every
   * season so far), from Raider.io's keystone-title cutoffs; null where none
   * is recorded. Absent from a list stored before it was added.
   */
  keystoneMasterScore?: number | null;
}

/** The catalogue's keys in Redis, under the cache prefix: one value each, for every replica. */
export const RAIDS_CACHE_KEY = 'pve:raids';
export const MPLUS_SEASONS_CACHE_KEY = 'pve:mplus-seasons';

/**
 * The shortest time between two reloads of the Mythic+ seasons on one replica,
 * when a live season is missing from them: Rankwarden may record the new
 * season in `mplus_season_state` before it catalogues it in `mplus_seasons`.
 */
export const MPLUS_SEASONS_RELOAD_COOLDOWN_MS = 60_000;

interface RaidDocument extends Omit<CatalogueRaid, 'shortName' | 'icon' | 'starts' | 'ends'> {
  shortName?: string | null;
  icon?: string | null;
  starts?: Record<string, Date>;
  ends?: Record<string, Date>;
}

/** The end Raider.io gives a raid or season still open, until the real one is known. */
const OPEN_END = Date.UTC(2030, 0, 1);

/**
 * Whether a raid is open in some region at `now`: started there, and not
 * ended — no end, or one still ahead. Raider.io gives a raid in progress its
 * announced end (The Venomous Abyss: 2027-02-23) and a raid not yet out a
 * future start with the placeholder end (The Worldcore), so neither the end
 * alone nor the placeholder tells it. Decided on each call, so a raid
 * catalogued ahead of its release becomes current on the day, without a reload.
 */
export function isOpen(raid: Pick<CatalogueRaid, 'starts' | 'ends'>, now = Date.now()): boolean {
  return Object.entries(raid.starts).some(([region, start]) => {
    if (!start || Date.parse(start) > now) return false;
    const end = raid.ends[region];
    return end == null || Date.parse(end) > now;
  });
}

/** Whether a raid has opened in some region by `now`. */
const hasStarted = (raid: Pick<CatalogueRaid, 'starts'>, now: number): boolean =>
  Object.values(raid.starts).some((start) => start != null && Date.parse(start) <= now);

export const isoDates = (dates: Record<string, Date> | undefined): Record<string, string> =>
  Object.fromEntries(
    Object.entries(dates ?? {}).map(([region, date]) => [region, new Date(date).toISOString()]),
  );

export const endDates = (dates: Record<string, Date> | undefined): Record<string, string | null> =>
  Object.fromEntries(
    Object.entries(dates ?? {}).map(([region, date]) => {
      const time = new Date(date).getTime();
      return [region, time === OPEN_END ? null : new Date(time).toISOString()];
    }),
  );

/** A quantile cutoff in `mplus_seasons.cutoffs.<region>.quantiles`; `all` is both factions. */
interface QuantileCutoff {
  all?: { minScore?: number | null } | null;
}

interface MplusSeasonDocument extends Omit<CatalogueMplusSeason, 'cutoffs'> {
  starts?: Record<string, Date>;
  cutoffs?: Record<
    string,
    {
      quantiles?: { p999?: QuantileCutoff; p990?: QuantileCutoff };
      keystones?: { keystoneMaster?: { score?: number | null } | null };
    }
  >;
}

const minScoreOf = (cutoff: QuantileCutoff | undefined): number | null =>
  cutoff?.all?.minScore ?? null;

/** The earliest start across regions, for ordering; 0 when none is recorded. */
function firstStart(starts: Record<string, Date> | undefined): number {
  const times = Object.values(starts ?? {}).map((date) => new Date(date).getTime());

  return times.length > 0 ? Math.min(...times) : 0;
}

/** Newest expansion first, then the latest to open within it. */
export const newestFirst = (
  a: { expansionId: number; starts?: Record<string, Date> },
  b: { expansionId: number; starts?: Record<string, Date> },
) => b.expansionId - a.expansionId || firstStart(b.starts) - firstStart(a.starts);

/**
 * Every raid and Mythic+ season Rankwarden catalogues, from `raids` and
 * `mplus_seasons`. Both are a few dozen small documents that change about once
 * a day.
 *
 * Each list is one value in Redis (`RAIDS_CACHE_KEY`, `MPLUS_SEASONS_CACHE_KEY`),
 * so every replica serves the same catalogue. Filled on demand: the first call
 * that finds a key missing reads Mongo and stores the list for
 * `PVE_CATALOGUE_TTL_SECONDS` (10 minutes: a reload is ~35 KB and a few ms).
 * Concurrent misses on one replica share that read. If Redis is away, each call reads Mongo instead; if Mongo fails
 * too, the call fails.
 *
 * A Mythic+ rollover does not wait for the day: when a live season from
 * `mplus_season_state` is missing from the stored list, the list is read from
 * Mongo again and stored, at most once a minute per replica
 * (`MPLUS_SEASONS_RELOAD_COOLDOWN_MS`). Otherwise every `season=current` board
 * would answer 404 until the value expired.
 *
 * Only what the lookups and `GET /pve/raids` need is kept: slugs, names,
 * expansions, a raid's bosses, icon and regional dates, a season's dungeon ids
 * and its top 0.1% / 1% scores. Raid rankings, keystone-title cutoffs and
 * archive progress — most of the documents' size — are never read.
 */
@Injectable()
export class PveCatalogue {
  private readonly logger = new RunLogger(PveCatalogue.name);
  private readonly ttlSeconds: number;
  /** When this replica last reloaded the Mythic+ seasons for a missing live season. */
  private seasonsReloadedAt = -Infinity;
  private seasonsReload: Promise<CatalogueMplusSeason[]> | null = null;

  constructor(
    private readonly mongo: MongoService,
    private readonly cache: CacheService,
    private readonly bossIcons: BossIcons,
    private readonly currentSeasons: CurrentSeasons,
    config: ConfigService<Env, true>,
  ) {
    this.ttlSeconds = config.get('PVE_CATALOGUE_TTL_SECONDS', { infer: true });
  }

  /**
   * Newest expansion first, then the latest to open within it. Each boss with
   * its icon, added as the list is served from the icons' own value in Redis:
   * the catalogue's value carries none, so a new icon shows at once, not when
   * the catalogue is next read from Mongo.
   */
  async raids(): Promise<CatalogueRaid[]> {
    const [stored, icons] = await Promise.all([
      this.cache.getOrLoad(RAIDS_CACHE_KEY, () => this.loadRaids(), this.ttlSeconds),
      this.bossIcons.all(),
    ]);
    // Never null: the loader returns a list, empty at worst, or throws.
    const raids = stored!;

    return raids.map((raid) => ({
      ...raid,
      encounters: raid.encounters.map(({ id, slug, name }) => ({
        id,
        slug,
        name,
        iconUrl: icons[bossIconKey(raid.slug, slug)] ?? null,
      })),
    }));
  }

  /**
   * Newest expansion first, then the latest to open within it. Reloaded first
   * when a region's live season is not in it (see the class comment).
   */
  async mplusSeasons(): Promise<CatalogueMplusSeason[]> {
    // Never null, as with the raids.
    const seasons = (await this.cache.getOrLoad(
      MPLUS_SEASONS_CACHE_KEY,
      () => this.loadSeasons(),
      this.ttlSeconds,
    ))!;

    return (await this.missesLiveSeason(seasons)) ? this.reloadSeasons(seasons) : seasons;
  }

  /** Whether a region's live season, as `mplus_season_state` has it, is missing from `seasons`. */
  private async missesLiveSeason(seasons: CatalogueMplusSeason[]): Promise<boolean> {
    let live: string[];
    try {
      live = (await this.currentSeasons.mplusSeasons()).map((state) => state.season);
    } catch {
      // The catalogue still answers when the season state cannot be read.
      return false;
    }
    const known = new Set(seasons.map((season) => season.slug));

    return live.some((slug) => !known.has(slug));
  }

  /**
   * Reads the seasons from Mongo again and stores them for every replica. At
   * most once per cooldown on this replica, concurrent callers sharing the
   * read; within the cooldown, or if the read fails, `stale` is answered.
   */
  private async reloadSeasons(stale: CatalogueMplusSeason[]): Promise<CatalogueMplusSeason[]> {
    if (this.seasonsReload) return this.seasonsReload;
    if (Date.now() - this.seasonsReloadedAt < MPLUS_SEASONS_RELOAD_COOLDOWN_MS) return stale;

    this.seasonsReloadedAt = Date.now();
    this.seasonsReload = (async () => {
      try {
        const seasons = await this.loadSeasons();
        await this.cache.set(MPLUS_SEASONS_CACHE_KEY, seasons, this.ttlSeconds);
        this.logger.log('Mythic+ seasons reloaded: a live season was missing from them');

        return seasons;
      } catch (error) {
        this.logger.warn(`Mythic+ seasons reload failed: ${(error as Error).message}`);

        return stale;
      } finally {
        this.seasonsReload = null;
      }
    })();

    return this.seasonsReload;
  }

  async raidSlugs(): Promise<string[]> {
    return (await this.raids()).map((raid) => raid.slug);
  }

  async mplusSeasonSlugs(): Promise<string[]> {
    return (await this.mplusSeasons()).map((season) => season.slug);
  }

  async raid(slug: string): Promise<CatalogueRaid | null> {
    return (await this.raids()).find((raid) => raid.slug === slug) ?? null;
  }

  /**
   * The raids of the newest expansion that has one already open or past; a
   * raid catalogued ahead of its release (a new expansion's) does not count
   * until it starts. With none started anywhere, the newest expansion's.
   */
  async currentExpansionRaids(now = Date.now()): Promise<CatalogueRaid[]> {
    return currentExpansionRaidsOf(await this.raids(), now);
  }

  /**
   * The raid in progress: of the current expansion's raids open now in some
   * region (`isOpen`), the one with the most bosses — the tier's main raid,
   * not a one-boss raid that opened beside it. Between tiers, when none is
   * open, the expansion's raids that have started are taken, else all of
   * them. A tie goes to the newer raid. Null only with an empty catalogue.
   */
  async currentRaid(now = Date.now()): Promise<CatalogueRaid | null> {
    return currentRaidOf(await this.raids(), now);
  }

  async mplusSeason(slug: string): Promise<CatalogueMplusSeason | null> {
    return (await this.mplusSeasons()).find((season) => season.slug === slug) ?? null;
  }

  private async loadRaids(): Promise<StoredRaid[]> {
    const raids = await this.mongo
      .collection<RaidDocument>(Collections.Raids)
      .find(
        {},
        {
          projection: {
            _id: 0,
            slug: 1,
            name: 1,
            shortName: 1,
            icon: 1,
            encounters: 1,
            expansionId: 1,
            starts: 1,
            ends: 1,
          },
        },
      )
      .toArray();

    this.logger.log(`Raids read: ${raids.length}, cached for ${this.ttlSeconds}s`);

    return raids.sort(newestFirst).map((raid) => ({
      slug: raid.slug,
      name: raid.name,
      shortName: raid.shortName ?? null,
      expansionId: raid.expansionId,
      icon: raid.icon ?? null,
      starts: isoDates(raid.starts),
      ends: endDates(raid.ends),
      encounters: (raid.encounters ?? []).map(({ id, slug, name }) => ({ id, slug, name })),
    }));
  }

  private async loadSeasons(): Promise<CatalogueMplusSeason[]> {
    const seasons = await this.mongo
      .collection<MplusSeasonDocument>(Collections.MplusSeasons)
      .find(
        {},
        {
          // The quantile cutoffs and the Keystone Master score only: the other
          // keystone-title cutoffs and fetch bookkeeping
          // next to them are not needed.
          projection: {
            _id: 0,
            slug: 1,
            name: 1,
            dungeonIds: 1,
            expansionId: 1,
            starts: 1,
            ...Object.fromEntries(
              RAIDERIO_REGIONS.flatMap((region) => [
                [`cutoffs.${region}.quantiles`, 1],
                [`cutoffs.${region}.keystones.keystoneMaster.score`, 1],
              ]),
            ),
          },
        },
      )
      .toArray();

    this.logger.log(`Mythic+ seasons read: ${seasons.length}, cached for ${this.ttlSeconds}s`);

    return seasons.sort(newestFirst).map((season) => ({
      slug: season.slug,
      name: season.name,
      dungeonIds: season.dungeonIds ?? [],
      expansionId: season.expansionId,
      cutoffs: Object.fromEntries(
        Object.entries(season.cutoffs ?? {}).map(([region, cutoff]) => [
          region,
          {
            p999: minScoreOf(cutoff.quantiles?.p999),
            p990: minScoreOf(cutoff.quantiles?.p990),
          },
        ]),
      ),
      // The same in every region: the first recorded.
      keystoneMasterScore:
        Object.values(season.cutoffs ?? {})
          .map((cutoff) => cutoff.keystones?.keystoneMaster?.score)
          .find((score): score is number => typeof score === 'number' && score > 0) ?? null,
    }));
  }
}

/**
 * Of `raids` (the catalogue's, newest first), the raid in progress: what
 * `PveCatalogue.currentRaid` answers, for a caller holding the list.
 */
export function currentRaidOf<T extends CatalogueRaid>(raids: readonly T[], now: number): T | null {
  if (raids.length === 0) return null;
  const current = currentExpansionRaidsOf(raids, now);
  const open = current.filter((raid) => isOpen(raid, now));
  const started = current.filter((raid) => hasStarted(raid, now));
  const candidates = open.length > 0 ? open : started.length > 0 ? started : current;

  // Newest first already, so the first of the most bosses is the newer.
  return candidates.reduce<T | null>(
    (best, raid) => (!best || raid.encounters.length > best.encounters.length ? raid : best),
    null,
  );
}

/**
 * Of `raids` (the catalogue's), those of the newest expansion with one already
 * open or past; with none started anywhere, the newest expansion's. What
 * `PveCatalogue.currentExpansionRaids` answers, for a caller holding the list.
 */
export function currentExpansionRaidsOf<T extends CatalogueRaid>(
  raids: readonly T[],
  now: number,
): T[] {
  const started = raids.filter((raid) => hasStarted(raid, now));
  const newest = Math.max(...(started.length > 0 ? started : raids).map((r) => r.expansionId));

  return raids.filter((raid) => raid.expansionId === newest);
}
