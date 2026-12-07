import { Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import type { Env } from '../../config/env.schema.js';
import { Collections } from '../../database/collections.js';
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
  PvpRewardSeason,
  PvpSeasonRewards,
  PvpSeasonRewardsResponse,
} from './pvp-season-rewards.types.js';

/**
 * The season list's key in Redis, under the cache prefix; one season's is
 * `pvp:season-rewards:v3:<seasonId>`. `v3`: read from the seasons' own
 * `achievements`, not the retired `pvp_season_rewards`.
 */
export const PVP_REWARD_SEASONS_CACHE_KEY = 'pvp:season-rewards:v3:seasons';
const seasonKey = (seasonId: number) => `pvp:season-rewards:v3:${seasonId}`;

/** A season document with at least one achievement. */
const HAS_ACHIEVEMENTS = { 'achievements.0': { $exists: true } } as const;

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

/**
 * What each PvP season awarded — its titles and mounts, by achievement — from
 * the seasons Rankwarden already keeps: `archive_seasons` for finished seasons
 * (from The Burning Crusade's first; those before 27 from Rankwarden's own
 * data) and `season_state` for the live one. Both are per region, but a
 * season's achievements are the same in every region, so any region's do.
 * A finished season's archive wins over a live record of the same season.
 *
 * The season list and each season are cached apart, for
 * `SEASON_REWARDS_CACHE_TTL_SECONDS`, and a requested season is checked
 * against the list first, so an unknown id costs no read.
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

    const season = await this.cache.getOrLoad(
      seasonKey(listed.seasonId),
      () => this.load(listed),
      this.ttlSeconds,
    );
    // Gone between the list's read and this one: only a rollover or a test gets here.
    if (!season) {
      throw new NotFoundException({ message: `No rewards for PvP season ${listed.seasonId}` });
    }

    return { season, seasons: query.includeSeasons ? seasons : null };
  }

  /** Every season with rewards, newest first. */
  async seasons(): Promise<PvpRewardSeason[]> {
    // Never null: the loader returns a list, empty at worst, or throws.
    return (await this.cache.getOrLoad(
      PVP_REWARD_SEASONS_CACHE_KEY,
      async () => {
        const [archived, live] = await Promise.all([
          this.archive
            .aggregate<{ _id: number; name: string | null; names: string[] }>([
              { $match: HAS_ACHIEVEMENTS },
              {
                $group: {
                  _id: '$seasonId',
                  name: { $max: '$name' },
                  names: { $first: '$achievements.name' },
                },
              },
            ])
            .toArray(),
          this.live
            .find(HAS_ACHIEVEMENTS, {
              projection: { _id: 0, seasonId: 1, name: 1, 'achievements.name': 1 },
            })
            .toArray(),
        ]);

        const seasons = new Map<number, PvpRewardSeason>();
        for (const season of archived) {
          seasons.set(season._id, pvpRewardSeasonOf(season._id, season.name, season.names));
        }
        for (const season of live) {
          if (seasons.has(season.seasonId)) continue;
          const names = (season.achievements ?? []).map((achievement) => achievement.name ?? '');
          seasons.set(season.seasonId, pvpRewardSeasonOf(season.seasonId, season.name, names));
        }

        return [...seasons.values()].sort((a, b) => b.seasonId - a.seasonId);
      },
      this.ttlSeconds,
    ))!;
  }

  private async load(listed: PvpRewardSeason): Promise<PvpSeasonRewards | null> {
    const filter = { seasonId: listed.seasonId, ...HAS_ACHIEVEMENTS };
    const projection = { _id: 0, achievements: 1 };

    const archived = await this.archive.findOne(filter, { projection });
    const document = archived ?? (await this.live.findOne(filter, { projection }));
    if (!document) return null;

    return {
      ...listed,
      achievements: (document.achievements ?? []).map(seasonAchievementOf),
      provisional: archived === null,
    };
  }

  private get archive() {
    return this.mongo.collection<ArchiveSeasonDocument>(Collections.ArchiveSeasons);
  }

  private get live() {
    return this.mongo.collection<SeasonStateDocument>(Collections.SeasonState);
  }
}
