import { Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import type { Env } from '../../config/env.schema.js';
import { Collections, Indexes } from '../../database/collections.js';
import { MongoService } from '../../database/mongo.service.js';
import { CacheService } from '../../redis/cache.service.js';
import { PveCatalogue } from '../../seasons/pve-catalogue.service.js';
import { isProvisional } from '../../seasons/season-rewards.js';
import type { MplusSeasonRewardsQuery } from './dto/mplus-season-rewards-query.dto.js';
import type {
  MplusRewardSeason,
  MplusSeasonRewards,
  MplusSeasonRewardsDocument,
  MplusSeasonRewardsResponse,
} from './mplus-season-rewards.types.js';

/** The season list's key in Redis, under the cache prefix; one season's is `…:<slug>`. */
export const MPLUS_REWARD_SEASONS_CACHE_KEY = 'pve:season-rewards:seasons';
const seasonKey = (slug: string) => `pve:season-rewards:${slug}`;

/** The answer's fields only: Rankwarden's bookkeeping, and anything it adds later, stay out. */
export const mplusSeasonRewardsOf = (document: MplusSeasonRewardsDocument): MplusSeasonRewards => ({
  slug: document.slug,
  name: document.name,
  expansion: document.expansion,
  expansionSeason: document.expansionSeason,
  rewards: document.rewards ?? [],
  provisional: isProvisional(document),
});

/**
 * Newest first, in the Mythic+ catalogue's order (`PveCatalogue`: newest
 * expansion, then the latest to open): a slug says nothing about order on its
 * own. A season the catalogue does not list goes last.
 */
export function newestFirst(
  seasons: MplusRewardSeason[],
  catalogueOrder: readonly string[],
): MplusRewardSeason[] {
  const rank = new Map(catalogueOrder.map((slug, index) => [slug, index]));
  const rankOf = (slug: string) => rank.get(slug) ?? Number.MAX_SAFE_INTEGER;

  return [...seasons].sort(
    (a, b) =>
      rankOf(a.slug) - rankOf(b.slug) ||
      b.expansionSeason - a.expansionSeason ||
      a.slug.localeCompare(b.slug),
  );
}

/**
 * What each Mythic+ season's achievements awarded — titles and mounts, from
 * Keystone Explorer to the top 0.1% title — from Rankwarden's
 * `mplus_season_rewards`: one document per season, from Battle for Azeroth
 * Season 4, the same in every region.
 *
 * Cached as the PvP rewards are (`PvpSeasonRewardsService`): the season list
 * and each season apart, for `SEASON_REWARDS_CACHE_TTL_SECONDS`, and a
 * requested season checked against the list before any read.
 */
@Injectable()
export class MplusSeasonRewardsService {
  private readonly ttlSeconds: number;

  constructor(
    private readonly mongo: MongoService,
    private readonly cache: CacheService,
    private readonly catalogue: PveCatalogue,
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
    // Gone between the list's read and this one: Rankwarden does not delete
    // seasons, so only a test or a hand edit gets here.
    if (!season) throw new NotFoundException({ message: `No rewards for Mythic+ season ${slug}` });

    return { season, seasons: query.includeSeasons ? seasons : null };
  }

  /** Every season with rewards, newest first. */
  async seasons(): Promise<MplusRewardSeason[]> {
    // Never null: the loader returns a list, empty at worst, or throws.
    return (await this.cache.getOrLoad(
      MPLUS_REWARD_SEASONS_CACHE_KEY,
      async () => {
        const [seasons, order] = await Promise.all([
          this.collection
            .find(
              {},
              {
                projection: { _id: 0, slug: 1, name: 1, expansion: 1, expansionSeason: 1 },
                hint: Indexes.MplusSeasonRewardsSlug,
              },
            )
            .toArray() as Promise<MplusRewardSeason[]>,
          this.catalogue.mplusSeasonSlugs(),
        ]);

        return newestFirst(seasons, order);
      },
      this.ttlSeconds,
    ))!;
  }

  private async load(slug: string): Promise<MplusSeasonRewards | null> {
    const document = await this.collection.findOne(
      { slug },
      { projection: { _id: 0 }, hint: Indexes.MplusSeasonRewardsSlug },
    );

    return document && mplusSeasonRewardsOf(document);
  }

  private get collection() {
    return this.mongo.collection<MplusSeasonRewardsDocument>(Collections.MplusSeasonRewards);
  }
}
