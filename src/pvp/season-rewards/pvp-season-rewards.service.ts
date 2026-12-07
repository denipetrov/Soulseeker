import { Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import type { Env } from '../../config/env.schema.js';
import { Collections, Indexes } from '../../database/collections.js';
import { MongoService } from '../../database/mongo.service.js';
import { CacheService } from '../../redis/cache.service.js';
import { isProvisional } from '../../seasons/season-rewards.js';
import type { PvpSeasonRewardsQuery } from './dto/pvp-season-rewards-query.dto.js';
import type {
  PvpRewardSeason,
  PvpRewardSet,
  PvpSeasonRewards,
  PvpSeasonRewardsDocument,
  PvpSeasonRewardsResponse,
} from './pvp-season-rewards.types.js';

/** The answer's fields only: Rankwarden's bookkeeping, and anything it adds later, stay out. */
export const pvpSeasonRewardsOf = (document: PvpSeasonRewardsDocument): PvpSeasonRewards => ({
  seasonId: document.seasonId,
  name: document.name,
  expansion: document.expansion,
  expansionSeason: document.expansionSeason,
  prefix: document.prefix,
  gladiatorMount: document.gladiatorMount ?? null,
  viciousMounts: document.viciousMounts ?? [],
  sets: (document.sets ?? []).map((set): PvpRewardSet => ({
    transmogSetId: set.transmogSetId,
    name: set.name,
    elite: set.elite,
    classes: set.classes.map((cls) => ({ id: cls.id, name: cls.name })),
    pieces: (set.pieces ?? []).map((piece) => ({
      slot: piece.slot,
      appearanceId: piece.appearanceId,
      displayId: piece.displayId,
      icon: piece.icon ?? null,
      itemIds: piece.itemIds ?? [],
    })),
  })),
  provisional: isProvisional(document),
});

/** The season list's key in Redis, under the cache prefix; one season's is `pvp:season-rewards:v2:<seasonId>`. */
export const PVP_REWARD_SEASONS_CACHE_KEY = 'pvp:season-rewards:seasons';
/** `v2`: sets carry `pieces` (slot, appearance, display id, icon) instead of a flat `itemIds`. */
const seasonKey = (seasonId: number) => `pvp:season-rewards:v2:${seasonId}`;

/**
 * What each PvP season awarded beyond its titles and cutoffs — the Gladiator
 * and Vicious mounts and the class sets — from Rankwarden's
 * `pvp_season_rewards`: one document per season, from The Burning Crusade's
 * first, the same in every region.
 *
 * The season list (a few fields per season) and each season's rewards are
 * cached apart, for `SEASON_REWARDS_CACHE_TTL_SECONDS`: a season's sets carry
 * a few hundred item ids, and a page shows one season at a time. A requested
 * season is checked against the cached list first, so an unknown id costs no
 * read.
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
    const seasonId = query.season ?? seasons[0]?.seasonId;

    if (seasonId === undefined) {
      throw new NotFoundException({ message: 'No PvP season has rewards yet' });
    }
    if (!seasons.some((season) => season.seasonId === seasonId)) {
      throw new NotFoundException({ message: `No rewards for PvP season ${seasonId}` });
    }

    const season = await this.cache.getOrLoad(
      seasonKey(seasonId),
      () => this.load(seasonId),
      this.ttlSeconds,
    );
    // Gone between the list's read and this one: Rankwarden does not delete
    // seasons, so only a test or a hand edit gets here.
    if (!season) throw new NotFoundException({ message: `No rewards for PvP season ${seasonId}` });

    return { season, seasons: query.includeSeasons ? seasons : null };
  }

  /** Every season with rewards, newest first. */
  async seasons(): Promise<PvpRewardSeason[]> {
    // Never null: the loader returns a list, empty at worst, or throws.
    return (await this.cache.getOrLoad(
      PVP_REWARD_SEASONS_CACHE_KEY,
      () =>
        this.collection
          .find(
            {},
            {
              projection: {
                _id: 0,
                seasonId: 1,
                name: 1,
                expansion: 1,
                expansionSeason: 1,
                prefix: 1,
              },
              hint: Indexes.PvpSeasonRewardsSeason,
            },
          )
          .sort({ seasonId: -1 })
          .toArray() as Promise<PvpRewardSeason[]>,
      this.ttlSeconds,
    ))!;
  }

  private async load(seasonId: number): Promise<PvpSeasonRewards | null> {
    const document = await this.collection.findOne(
      { seasonId },
      { projection: { _id: 0 }, hint: Indexes.PvpSeasonRewardsSeason },
    );

    return document && pvpSeasonRewardsOf(document);
  }

  private get collection() {
    return this.mongo.collection<PvpSeasonRewardsDocument>(Collections.PvpSeasonRewards);
  }
}
