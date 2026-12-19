import { Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { RunLogger } from '@denipetrov/spirit-link/logging';

import type { Env } from '../../config/env.schema.js';
import { Collections, Indexes } from '../../database/collections.js';
import { MongoService } from '../../database/mongo.service.js';
import { CacheService } from '../../redis/cache.service.js';
import { type SeasonAchievement, seasonAchievementOf } from '../../seasons/season-rewards.js';
import { pvpTitleKind } from '../character/pvp-history.js';
import type { ArchiveSeasonDocument, SeasonStateDocument } from '../entities/season.entity.js';
import type { PvpSeasonRewardsQuery } from './dto/pvp-season-rewards-query.dto.js';
import { pvpRewardRankOf } from './pvp-reward-rank.js';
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
 * `pvp:season-rewards:v7:<seasonId>`. `v7`: Vicious mounts' `itemId` and
 * `itemCandidateIds`.
 */
export const PVP_REWARD_SEASONS_CACHE_KEY = 'pvp:season-rewards:v7:seasons';
const seasonKey = (seasonId: number) => `pvp:season-rewards:v7:${seasonId}`;

/** Alliance first, then Horde, then a mount either side can use. */
const FACTION_ORDER = { ALLIANCE: 0, HORDE: 1 } as const;

const GEAR_LIST: Record<GearDocument['type'], keyof PvpSeasonGear> = {
  'gladiator-set': 'gladiatorSets',
  'elite-set': 'eliteSets',
  'gladiator-weapons': 'gladiatorWeapons',
  'elite-weapons': 'eliteWeapons',
  'gladiator-tabard': 'gladiatorTabards',
};

/**
 * How often each label names the gear a season owns: gear whose first season
 * it is. `null` counts too: the first season's plain "Gladiator's" sets.
 */
export type OwnedLabels = ReadonlyMap<string | null, number>;

/**
 * A season's label, from its gear: the word its Gladiator gear and titles carry
 * ("Wrathful"). Of the labels on the gear the season owns (a set earned in two
 * seasons is the first one's), the one the season's own "<label> Gladiator"
 * title has — season 5 owns Hateful, Deadly and Savage gear alike, and its
 * title is Deadly Gladiator; season 24's tabards say Dominant and Dominating —
 * else the most frequent, which may be none: season 1's ten plain
 * "Gladiator's" sets outvote the one arsenal it shares with Merciless. A
 * season that owns no gear (20: it wore 19's Vindictive sets) takes the word
 * from its Gladiator title, which is what the gear's label is.
 */
export function seasonLabelOf(
  owned: OwnedLabels | undefined,
  titles: readonly string[],
): string | null {
  const titled = new Set(
    titles
      .map((title) => /^(\S+) Gladiator$/.exec(title)?.[1])
      .filter((word) => word !== undefined),
  );
  const labels = [...(owned ?? new Map<string | null, number>())].sort(
    ([a, countA], [b, countB]) => countB - countA || (a ?? '').localeCompare(b ?? ''),
  );

  const matched = labels.find(([label]) => label !== null && titled.has(label));
  if (matched) return matched[0];
  if (labels.length > 0) return labels[0][0];

  return [...titled].sort()[0] ?? null;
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
      itemId: mount.itemId ?? null,
      // Only where the item is not known: a stored id wins over any candidates.
      itemCandidateIds: mount.itemId
        ? []
        : [...(mount.itemCandidateIds ?? [])].sort((a, b) => a - b),
      creatureDisplayId: mount.creatureDisplayId ?? null,
      image: mount.image ?? null,
    }));
}

/** The classes a set is for, as one key: a set per armour type has several. */
const classKey = (item: PvpGearItem) =>
  item.classes
    .map((cls) => cls.id)
    .sort((a, b) => a - b)
    .join(',');

/**
 * By kind, each list in class order (arsenals and tabards, with no class, by
 * item id). One look per class: where a season has an Elite set for the same
 * classes, its Gladiator set is left out; where it has an Elite arsenal, its
 * Gladiator arsenal is. A class with no Elite set keeps its Gladiator one.
 */
export function seasonGearOf(documents: readonly GearDocument[]): PvpSeasonGear {
  const gear: PvpSeasonGear = {
    gladiatorSets: [],
    eliteSets: [],
    gladiatorWeapons: [],
    eliteWeapons: [],
    gladiatorTabards: [],
  };
  const firstClass = (item: GearDocument) => item.classes?.[0]?.id ?? Number.MAX_SAFE_INTEGER;
  const faction = (item: GearDocument) => (item.faction ? FACTION_ORDER[item.faction] : -1);

  const ordered = [...documents].sort(
    (a, b) => firstClass(a) - firstClass(b) || faction(a) - faction(b) || a.id - b.id,
  );
  for (const item of ordered) {
    const list = GEAR_LIST[item.type];
    if (!list) continue;
    gear[list].push(gearItemOf(item));
  }

  const elite = new Set(gear.eliteSets.map(classKey));
  gear.gladiatorSets = gear.gladiatorSets.filter((set) => !elite.has(classKey(set)));
  if (gear.eliteWeapons.length > 0) gear.gladiatorWeapons = [];

  return gear;
}

const gearItemOf = (item: GearDocument): PvpGearItem => ({
  itemId: item.id,
  name: item.name,
  classes: (item.classes ?? []).map((cls) => ({ id: cls.id, name: cls.name })),
  seasonIds: [...(item.seasonIds ?? [])],
  description: item.description ?? null,
  useText: item.useText ?? null,
  faction: item.faction ?? null,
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
  private readonly logger = new RunLogger(PvpSeasonRewardsService.name);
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
    const [archived, live, mountSeasons, gearSeasons, ownedLabels] = await Promise.all([
      // Every finished season: its expansion, and its achievements' titles for the label.
      this.archive
        .aggregate<{
          _id: number;
          expansionId: number | null;
          achievements: number;
          titles: (string | null)[] | null;
        }>([
          {
            $group: {
              _id: '$seasonId',
              expansionId: { $max: '$expansionId' },
              achievements: { $max: { $size: { $ifNull: ['$achievements', []] } } },
              titles: { $max: '$achievements.title' },
            },
          },
        ])
        .toArray(),
      this.live
        .find({}, { projection: { _id: 0, seasonId: 1, expansionId: 1, 'achievements.title': 1 } })
        .toArray(),
      this.mounts.distinct('seasonId', { seasonId: { $ne: null } }),
      // A set no season names (`seasonIds: []`) would come back as `null`: distinct reads an
      // empty array as one. Rankwarden keeps two such ("Gladiator's Ragged Armor").
      this.gear.distinct('seasonIds', { 'seasonIds.0': { $exists: true } }),
      this.gear
        .aggregate<{ _id: { seasonId: number; label: string | null }; count: number }>([
          { $match: { 'seasonIds.0': { $exists: true } } },
          {
            $group: {
              _id: {
                seasonId: { $arrayElemAt: ['$seasonIds', 0] },
                label: { $ifNull: ['$label', null] },
              },
              count: { $sum: 1 },
            },
          },
        ])
        .toArray(),
    ]);

    const seasons = new Map<
      number,
      { expansionId: number | null; achievements: boolean; titles: string[] }
    >();
    const titlesOf = (titles: readonly (string | null | undefined)[] | null | undefined) =>
      (titles ?? []).filter((title): title is string => typeof title === 'string');
    for (const season of archived) {
      seasons.set(season._id, {
        expansionId: season.expansionId ?? null,
        achievements: season.achievements > 0,
        titles: titlesOf(season.titles),
      });
    }
    for (const season of live) {
      const known = seasons.get(season.seasonId);
      // Any region's expansion: a record not swept yet has none.
      const expansionId = known?.expansionId ?? season.expansionId ?? null;
      // The achievements: the archive's, or the first live region's that has them.
      if (known?.achievements) {
        known.expansionId = expansionId;
        continue;
      }
      const achievements = season.achievements ?? [];
      seasons.set(season.seasonId, {
        expansionId,
        achievements: achievements.length > 0,
        titles: titlesOf(achievements.map((achievement) => achievement.title)),
      });
    }

    const owned = new Map<number, Map<string | null, number>>();
    for (const { _id, count } of ownedLabels) {
      const labels = owned.get(_id.seasonId) ?? new Map<string | null, number>();
      labels.set(_id.label, count);
      owned.set(_id.seasonId, labels);
    }

    const rewarded = new Set<unknown>([
      ...[...seasons].filter(([, season]) => season.achievements).map(([id]) => id),
      ...mountSeasons,
      ...gearSeasons,
    ]);

    // Season ids only: a stray null or other value never becomes an empty entry.
    return [...rewarded]
      .filter((id): id is number => Number.isInteger(id) && (id as number) > 0)
      .sort((a, b) => b - a)
      .map((seasonId) => ({
        seasonId,
        label: seasonLabelOf(owned.get(seasonId), seasons.get(seasonId)?.titles ?? []),
        expansionId: seasons.get(seasonId)?.expansionId ?? null,
      }));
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
            projection: {
              _id: 0,
              id: 1,
              name: 1,
              itemId: 1,
              itemCandidateIds: 1,
              faction: 1,
              creatureDisplayId: 1,
              image: 1,
            },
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

    const achievements = (withAchievements?.achievements ?? []).map((stored) => {
      const achievement = seasonAchievementOf(stored);

      return { ...achievement, rank: pvpRewardRankOf(achievement.name) };
    });
    this.warnUnreadTitles(seasonId, achievements);

    return {
      ...listed,
      achievements,
      viciousMounts: viciousMountsOf(mounts),
      gear: seasonGearOf(gear),
      provisional: archived.length === 0,
    };
  }

  /**
   * The PvP history reads title achievements by their English names; a title
   * it reads nothing from (a new tier name or format) is logged here, so the
   * patterns in `pvp-history.ts` can be widened before players miss it.
   */
  private warnUnreadTitles(seasonId: number, achievements: readonly SeasonAchievement[]): void {
    const unread = achievements
      .filter(
        (achievement) => achievement.title !== null && pvpTitleKind(achievement.name) === null,
      )
      .map((achievement) => achievement.name);

    if (unread.length > 0) {
      this.logger.warn(
        `Season ${seasonId} has titles the PvP history does not read: ${unread.join(', ')}`,
      );
    }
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
