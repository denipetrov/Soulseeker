import { Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import type { Env } from '../../config/env.schema.js';
import { Collections, Indexes } from '../../database/collections.js';
import { MongoService } from '../../database/mongo.service.js';
import { CacheService } from '../../redis/cache.service.js';
import {
  labelOfPvpSeasonName,
  parseSeasonLabel,
  seasonAchievementOf,
  seasonLabelOf,
} from '../../seasons/season-rewards.js';
import type { ArchiveSeasonDocument, SeasonStateDocument } from '../entities/season.entity.js';
import type { PvpSeasonRewardsQuery } from './dto/pvp-season-rewards-query.dto.js';
import type {
  GearDocument,
  MountDocument,
  PvpGearItem,
  PvpRewardSeason,
  PvpSeasonGear,
  PvpSeasonRewards,
  PvpSeasonRewardsResponse,
  PvpViciousMount,
} from './pvp-season-rewards.types.js';

/**
 * The season list's key in Redis, under the cache prefix; one season's is
 * `pvp:season-rewards:v4:<seasonId>`. `v4`: with the Vicious mounts and gear.
 */
export const PVP_REWARD_SEASONS_CACHE_KEY = 'pvp:season-rewards:v4:seasons';
const seasonKey = (seasonId: number) => `pvp:season-rewards:v4:${seasonId}`;

/** Alliance first, then Horde, then a mount either side can use. */
const FACTION_ORDER = { ALLIANCE: 0, HORDE: 1 } as const;

const GEAR_LIST: Record<GearDocument['type'], keyof PvpSeasonGear> = {
  'gladiator-set': 'gladiatorSets',
  'elite-set': 'eliteSets',
  'gladiator-weapons': 'gladiatorWeapons',
  'elite-weapons': 'eliteWeapons',
};

/** The label, from the achievements' names first, then Blizzard's season name. */
export function pvpRewardSeasonOf(
  seasonId: number,
  name: string | null | undefined,
  achievementNames: readonly string[],
): PvpRewardSeason {
  const label = seasonLabelOf(achievementNames) ?? labelOfPvpSeasonName(name);

  return {
    seasonId,
    label,
    expansion: label ? (parseSeasonLabel(label)?.expansion ?? null) : null,
  };
}

/** The answer's fields only, Alliance first: anything Rankwarden adds later stays out. */
export function viciousMountsOf(documents: readonly MountDocument[]): PvpViciousMount[] {
  const rank = (mount: MountDocument) => (mount.faction ? FACTION_ORDER[mount.faction] : 2);

  return [...documents]
    .sort((a, b) => rank(a) - rank(b) || a.id - b.id)
    .map((mount) => ({
      id: mount.id,
      name: mount.name,
      faction: mount.faction ?? null,
      creatureDisplayId: mount.creatureDisplayId ?? null,
      image: mount.image ?? null,
    }));
}

/** By kind, each list in class order (arsenals, with no class, by item id). */
export function seasonGearOf(documents: readonly GearDocument[]): PvpSeasonGear {
  const gear: PvpSeasonGear = {
    gladiatorSets: [],
    eliteSets: [],
    gladiatorWeapons: [],
    eliteWeapons: [],
  };
  const firstClass = (item: GearDocument) => item.classes?.[0]?.id ?? Number.MAX_SAFE_INTEGER;

  for (const item of [...documents].sort((a, b) => firstClass(a) - firstClass(b) || a.id - b.id)) {
    const list = GEAR_LIST[item.type];
    if (!list) continue;
    gear[list].push(gearItemOf(item));
  }

  return gear;
}

const gearItemOf = (item: GearDocument): PvpGearItem => ({
  itemId: item.id,
  name: item.name,
  classes: (item.classes ?? []).map((cls) => ({ id: cls.id, name: cls.name })),
  seasonIds: [...(item.seasonIds ?? [])],
  description: item.description ?? null,
  useText: item.useText ?? null,
});

/**
 * What each PvP season awarded, from what Rankwarden keeps:
 *
 * - **Achievements** (titles and mounts as Blizzard describes them):
 *   `achievements` on `archive_seasons` (finished seasons, from The Burning
 *   Crusade's first; those before 27 from Rankwarden's own data) and
 *   `season_state` (the live one). Per region, but the same in every region,
 *   so any region's do; a finished season's archive wins over a live record.
 * - **Vicious mounts**: `mounts` by `seasonId`, a pair from season 26 on.
 * - **Gear**: `gear` by `seasonIds`, the Gladiator and Elite sets and arsenals.
 *
 * A season is listed when it has any of the three. The season list and each
 * season are cached apart, for `SEASON_REWARDS_CACHE_TTL_SECONDS`, and a
 * requested season is checked against the list first, so an unknown id costs
 * no read.
 */
@Injectable()
export class PvpSeasonRewardsService {
  private readonly ttlSeconds: number;

  constructor(
    private readonly mongo: MongoService,
    private readonly cache: CacheService,
    config: ConfigService<Env, true>,
  ) {
    this.ttlSeconds = config.get('SEASON_REWARDS_CACHE_TTL_SECONDS', { infer: true });
  }

  async rewards(query: PvpSeasonRewardsQuery): Promise<PvpSeasonRewardsResponse> {
    const seasons = await this.seasons();
    const listed =
      query.season === null
        ? seasons[0]
        : seasons.find((season) => season.seasonId === query.season);

    if (!listed) {
      throw new NotFoundException({
        message:
          query.season === null
            ? 'No PvP season has rewards yet'
            : `No rewards for PvP season ${query.season}`,
      });
    }

    // Never null: a listed season loads, its lists empty at worst.
    const season = (await this.cache.getOrLoad(
      seasonKey(listed.seasonId),
      () => this.load(listed),
      this.ttlSeconds,
    ))!;

    return { season, seasons: query.includeSeasons ? seasons : null };
  }

  /** Every season with rewards, newest first. */
  async seasons(): Promise<PvpRewardSeason[]> {
    // Never null: the loader returns a list, empty at worst, or throws.
    return (await this.cache.getOrLoad(
      PVP_REWARD_SEASONS_CACHE_KEY,
      () => this.loadSeasons(),
      this.ttlSeconds,
    ))!;
  }

  private async loadSeasons(): Promise<PvpRewardSeason[]> {
    const [archived, live, mountSeasons, gearSeasons] = await Promise.all([
      // Every finished season, for its name, and its achievements' names for the label.
      this.archive
        .aggregate<{ _id: number; name: string | null; names: string[] | null }>([
          {
            $group: {
              _id: '$seasonId',
              name: { $max: '$name' },
              names: { $max: '$achievements.name' },
            },
          },
        ])
        .toArray(),
      this.live
        .find({}, { projection: { _id: 0, seasonId: 1, name: 1, 'achievements.name': 1 } })
        .toArray(),
      this.mounts.distinct('seasonId', { seasonId: { $ne: null } }),
      // A set no season names (`seasonIds: []`) would come back as `null`: distinct reads an
      // empty array as one. Rankwarden keeps two such ("Gladiator's Ragged Armor").
      this.gear.distinct('seasonIds', { 'seasonIds.0': { $exists: true } }),
    ]);

    const names = new Map<number, { name: string | null; achievements: string[] }>();
    for (const season of archived) {
      names.set(season._id, { name: season.name, achievements: season.names ?? [] });
    }
    for (const season of live) {
      const known = names.get(season.seasonId);
      if (known?.achievements.length) continue;
      names.set(season.seasonId, {
        name: known?.name ?? season.name ?? null,
        achievements: (season.achievements ?? []).map((achievement) => achievement.name ?? ''),
      });
    }

    const rewarded = new Set<unknown>([
      ...[...names].filter(([, season]) => season.achievements.length > 0).map(([id]) => id),
      ...mountSeasons,
      ...gearSeasons,
    ]);

    // Season ids only: a stray null or other value never becomes an empty entry.
    return [...rewarded]
      .filter((id): id is number => Number.isInteger(id) && (id as number) > 0)
      .sort((a, b) => b - a)
      .map((seasonId) => {
        const season = names.get(seasonId);
        return pvpRewardSeasonOf(seasonId, season?.name, season?.achievements ?? []);
      });
  }

  private async load(listed: PvpRewardSeason): Promise<PvpSeasonRewards> {
    const { seasonId } = listed;
    const projection = { _id: 0, achievements: 1 };

    const [archived, live, mounts, gear] = await Promise.all([
      this.archive.find({ seasonId }, { projection }).toArray(),
      this.live.find({ seasonId }, { projection }).toArray(),
      this.mounts
        .find(
          { seasonId },
          {
            projection: { _id: 0, id: 1, name: 1, faction: 1, creatureDisplayId: 1, image: 1 },
            hint: Indexes.MountSeason,
          },
        )
        .toArray(),
      this.gear
        .find(
          { seasonIds: seasonId },
          { projection: { _id: 0, addedAt: 0 }, hint: Indexes.GearSeason },
        )
        .toArray(),
    ]);

    // Any region's: they are the same. The archive's first, once the season is in it.
    const withAchievements = [...archived, ...live].find(
      (document) => (document.achievements?.length ?? 0) > 0,
    );

    return {
      ...listed,
      achievements: (withAchievements?.achievements ?? []).map(seasonAchievementOf),
      viciousMounts: viciousMountsOf(mounts),
      gear: seasonGearOf(gear),
      provisional: archived.length === 0,
    };
  }

  private get archive() {
    return this.mongo.collection<ArchiveSeasonDocument>(Collections.ArchiveSeasons);
  }

  private get live() {
    return this.mongo.collection<SeasonStateDocument>(Collections.SeasonState);
  }

  private get mounts() {
    return this.mongo.collection<MountDocument>(Collections.Mounts);
  }

  private get gear() {
    return this.mongo.collection<GearDocument>(Collections.Gear);
  }
}
