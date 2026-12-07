import { Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import type { Env } from '../../config/env.schema.js';
import { Collections } from '../../database/collections.js';
import { MongoService } from '../../database/mongo.service.js';
import { CacheService } from '../../redis/cache.service.js';
import { newestFirst } from '../../seasons/pve-catalogue.service.js';
import { parseSeasonLabel, seasonAchievementOf } from '../../seasons/season-rewards.js';
import type { MplusSeasonRewardsQuery } from './dto/mplus-season-rewards-query.dto.js';
import type {
  MplusRewardSeason,
  MplusSeasonRewards,
  MplusSeasonRewardsDocument,
  MplusSeasonRewardsResponse,
} from './mplus-season-rewards.types.js';

/**
 * The season list's key in Redis, under the cache prefix; one season's is
 * `pve:season-rewards:v2:<slug>`. `v2`: read from `mplus_seasons.rewards`, not
 * the retired `mplus_season_rewards`.
 */
export const MPLUS_REWARD_SEASONS_CACHE_KEY = 'pve:season-rewards:v2:seasons';
const seasonKey = (slug: string) => `pve:season-rewards:v2:${slug}`;

/** A season with at least one rewarding achievement. */
const HAS_ACHIEVEMENTS = { 'rewards.achievements.0': { $exists: true } } as const;

export function mplusRewardSeasonOf(document: MplusSeasonRewardsDocument): MplusRewardSeason {
  const label = document.rewards?.label ?? null;

  return {
    slug: document.slug,
    name: document.name,
    label,
    expansion: label ? (parseSeasonLabel(label)?.expansion ?? null) : null,
  };
}

/**
 * What each Mythic+ season's achievements awarded — the Keystone tiers' titles
 * and mounts and the top 0.1% title — from `mplus_seasons.rewards`, which
 * Rankwarden reads from Blizzard. The same in every region. Seasons Blizzard
 * serves nothing for (Legion, Battle for Azeroth's first) are not listed.
 *
 * Newest first, as the Mythic+ catalogue orders seasons (newest expansion,
 * then the latest to open). Cached as the PvP rewards are
 * (`PvpSeasonRewardsService`): the list and each season apart, for
 * `SEASON_REWARDS_CACHE_TTL_SECONDS`, a requested season checked against the
 * list before any read.
 */
@Injectable()
export class MplusSeasonRewardsService {
  private readonly ttlSeconds: number;

  constructor(
    private readonly mongo: MongoService,
    private readonly cache: CacheService,
    config: ConfigService<Env, true>,
  ) {
    this.ttlSeconds = config.get('SEASON_REWARDS_CACHE_TTL_SECONDS', { infer: true });
  }

  async rewards(query: MplusSeasonRewardsQuery): Promise<MplusSeasonRewardsResponse> {
    const seasons = await this.seasons();
    const slug = query.season ?? seasons[0]?.slug;

    if (slug === undefined) {
      throw new NotFoundException({ message: 'No Mythic+ season has rewards yet' });
    }
    if (!seasons.some((season) => season.slug === slug)) {
      throw new NotFoundException({ message: `No rewards for Mythic+ season ${slug}` });
    }

    const season = await this.cache.getOrLoad(
      seasonKey(slug),
      () => this.load(slug),
      this.ttlSeconds,
    );
    // Gone between the list's read and this one: only a hand edit or a test gets here.
    if (!season) throw new NotFoundException({ message: `No rewards for Mythic+ season ${slug}` });

    return { season, seasons: query.includeSeasons ? seasons : null };
  }

  /** Every season with rewards, newest first. */
  async seasons(): Promise<MplusRewardSeason[]> {
    // Never null: the loader returns a list, empty at worst, or throws.
    return (await this.cache.getOrLoad(
      MPLUS_REWARD_SEASONS_CACHE_KEY,
      async () => {
        const documents = await this.collection
          .find(HAS_ACHIEVEMENTS, {
            projection: {
              _id: 0,
              slug: 1,
              name: 1,
              expansionId: 1,
              starts: 1,
              'rewards.label': 1,
            },
          })
          .toArray();

        return documents.sort(newestFirst).map(mplusRewardSeasonOf);
      },
      this.ttlSeconds,
    ))!;
  }

  private async load(slug: string): Promise<MplusSeasonRewards | null> {
    const document = await this.collection.findOne(
      { slug, ...HAS_ACHIEVEMENTS },
      { projection: { _id: 0, slug: 1, name: 1, expansionId: 1, rewards: 1 } },
    );
    if (!document) return null;

    return {
      ...mplusRewardSeasonOf(document),
      achievements: (document.rewards?.achievements ?? []).map(seasonAchievementOf),
      pvpSeasonId: document.rewards?.pvpSeasonId ?? null,
      provisional: document.rewards?.finalised !== true,
    };
  }

  private get collection() {
    return this.mongo.collection<MplusSeasonRewardsDocument>(Collections.MplusSeasons);
  }
}
