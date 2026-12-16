import { Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Filter } from 'mongodb';

import type { Env } from '../../config/env.schema.js';
import { Collections } from '../../database/collections.js';
import { MongoService } from '../../database/mongo.service.js';
import { CacheService } from '../../redis/cache.service.js';
import {
  newestFirst,
  PveCatalogue,
  type CatalogueRaid,
} from '../../seasons/pve-catalogue.service.js';
import { seasonAchievementOf, seasonMountOf } from '../../seasons/season-rewards.js';
import type {
  RaidFeat,
  RaidMountDrop,
  RaidRewards,
  RaidRewardsDocument,
  RewardRaid,
} from './raid-rewards.types.js';
import { startEarly } from '../../common/utils/start-early.js';

/**
 * The raid list's key in Redis, under the cache prefix; one raid's is
 * `pve:raid-rewards:v1:<slug>`.
 */
export const REWARD_RAIDS_CACHE_KEY = 'pve:raid-rewards:v1:raids';
const raidKey = (slug: string) => `pve:raid-rewards:v1:${slug}`;

/** A raid that awards anything: an achievement's reward, a feat or a boss mount. */
const HAS_REWARDS: Filter<RaidRewardsDocument> = {
  $or: [
    { 'rewards.achievements.0': { $exists: true } },
    { 'rewards.feats.0': { $exists: true } },
    { 'rewards.mounts.0': { $exists: true } },
  ],
};

const FEAT_KINDS: ReadonlySet<string> = new Set(['ahead-of-the-curve', 'cutting-edge']);

export function rewardRaidOf(document: RaidRewardsDocument): RewardRaid {
  return {
    slug: document.slug,
    name: document.name,
    shortName: document.shortName ?? null,
    expansionId: document.expansionId,
    icon: document.icon ?? null,
  };
}

/** The answer's fields only, by achievement id; a feat missing its id or kind is left out. */
export function raidFeatsOf(stored: RaidRewardsDocument['rewards']): RaidFeat[] {
  return (stored?.feats ?? [])
    .filter(
      (feat): feat is RaidFeat =>
        typeof feat.achievementId === 'number' && FEAT_KINDS.has(feat.kind ?? ''),
    )
    .map((feat) => ({
      achievementId: feat.achievementId,
      name: feat.name ?? '',
      kind: feat.kind,
      encounterName: feat.encounterName ?? '',
    }))
    .sort((a, b) => a.achievementId - b.achievementId);
}

/**
 * The answer's fields only, in the raid's boss order (a boss Rankwarden could
 * not match last), with the boss's slug; a drop without its item is left out.
 */
export function raidMountsOf(document: RaidRewardsDocument): RaidMountDrop[] {
  const encounters = document.encounters ?? [];
  const position = (id: number | null) => {
    const index = encounters.findIndex((encounter) => encounter.id === id);
    return index < 0 ? Number.MAX_SAFE_INTEGER : index;
  };

  return (document.rewards?.mounts ?? [])
    .filter((drop) => drop.item && typeof drop.item.id === 'number')
    .map((drop) => {
      const encounterId = drop.encounterId ?? null;
      return {
        encounterId,
        encounterSlug: encounters.find((encounter) => encounter.id === encounterId)?.slug ?? null,
        encounterName: drop.encounterName ?? '',
        item: { id: drop.item!.id, name: drop.item!.name },
        mount: seasonMountOf(drop.mount),
      };
    })
    .sort((a, b) => position(a.encounterId) - position(b.encounterId) || a.item.id - b.item.id);
}

/**
 * What each raid awards — the end boss's Mythic title and other achievement
 * rewards, Ahead of the Curve and Cutting Edge, and the mounts its bosses
 * drop — from `raids.rewards`, which Rankwarden reads from Blizzard's
 * Adventure Guide and achievements. A re-release (Fated, Awakened) carries its
 * original's rewards. Raids that award nothing (one-boss events) are not
 * listed.
 *
 * Newest first, as the raid catalogue orders raids. `current` is the raid in
 * progress (`PveCatalogue.currentRaid`), or the newest listed when that one
 * awards nothing. Cached as the season rewards are: the list and each raid
 * apart, for `SEASON_REWARDS_CACHE_TTL_SECONDS`, a requested raid checked
 * against the list before any read.
 */
@Injectable()
export class RaidRewardsService {
  private readonly ttlSeconds: number;

  constructor(
    private readonly mongo: MongoService,
    private readonly cache: CacheService,
    private readonly catalogue: PveCatalogue,
    config: ConfigService<Env, true>,
  ) {
    this.ttlSeconds = config.get('SEASON_REWARDS_CACHE_TTL_SECONDS', { infer: true });
  }

  /** One raid's rewards; `slug` null for the current raid. */
  async rewards(slug: string | null): Promise<RaidRewards> {
    // The raid in progress, only for `current`, read alongside the list.
    const current = slug === null ? startEarly(this.catalogue.currentRaid()) : null;
    const raids = await this.raids();
    const wanted = slug ?? (await this.currentSlug(raids, current!));

    if (wanted === undefined) {
      throw new NotFoundException({ message: 'No raid has rewards yet' });
    }
    if (!raids.some((raid) => raid.slug === wanted)) {
      throw new NotFoundException({ message: `No rewards for raid ${wanted}` });
    }

    const raid = await this.cache.getOrLoad(
      raidKey(wanted),
      () => this.load(wanted),
      this.ttlSeconds,
    );
    // Gone between the list's read and this one: only a hand edit or a test gets here.
    if (!raid) throw new NotFoundException({ message: `No rewards for raid ${wanted}` });

    return raid;
  }

  /** Every raid with rewards, newest first. */
  async raids(): Promise<RewardRaid[]> {
    // Never null: the loader returns a list, empty at worst, or throws.
    return (await this.cache.getOrLoad(
      REWARD_RAIDS_CACHE_KEY,
      async () => {
        const documents = await this.collection
          .find(HAS_REWARDS, {
            projection: {
              _id: 0,
              slug: 1,
              name: 1,
              shortName: 1,
              expansionId: 1,
              icon: 1,
              starts: 1,
            },
          })
          .toArray();

        return documents.sort(newestFirst).map(rewardRaidOf);
      },
      this.ttlSeconds,
    ))!;
  }

  private async currentSlug(
    raids: readonly RewardRaid[],
    currentRaid: Promise<CatalogueRaid | null>,
  ): Promise<string | undefined> {
    const current = (await currentRaid)?.slug;

    return raids.some((raid) => raid.slug === current) ? current : raids[0]?.slug;
  }

  private async load(slug: string): Promise<RaidRewards | null> {
    const document = await this.collection.findOne(
      { slug, ...HAS_REWARDS },
      {
        projection: {
          _id: 0,
          slug: 1,
          name: 1,
          shortName: 1,
          expansionId: 1,
          icon: 1,
          encounters: 1,
          rewards: 1,
        },
      },
    );
    if (!document) return null;

    const achievements = (document.rewards?.achievements ?? []).map(seasonAchievementOf);

    return {
      ...rewardRaidOf(document),
      achievements: achievements.sort(
        (a, b) =>
          (a.achievementId ?? Number.MAX_SAFE_INTEGER) -
          (b.achievementId ?? Number.MAX_SAFE_INTEGER),
      ),
      feats: raidFeatsOf(document.rewards),
      mounts: raidMountsOf(document),
      provisional: document.rewards?.finalised !== true,
    };
  }

  private get collection() {
    return this.mongo.collection<RaidRewardsDocument>(Collections.Raids);
  }
}
