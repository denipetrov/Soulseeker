import { Injectable } from '@nestjs/common';
import { searchNameOf } from '@denipetrov/spirit-link/search';
import type { RaidDifficulty } from '@denipetrov/spirit-link/constants';

import type { BossDocument } from '../../characters/entities/boss.entity.js';
import type { GuildDocument } from '../../characters/entities/guild.entity.js';
import type { RaidBoardsDocument } from '../../characters/entities/raid.entity.js';
import { Collections, Indexes } from '../../database/collections.js';
import { MongoService } from '../../database/mongo.service.js';

/** A guild as a request names it. */
export interface GuildKey {
  region: string;
  realmSlug: string;
  guildName: string;
}

/** What Rankwarden stores of a guild that Raider.io's profile lacks. */
export type StoredGuild = Pick<GuildDocument, 'id' | 'logo'>;

/** The guild's place on one boss's boards; null where it is not in the stored top 50. */
export interface BossRank {
  worldRank: number | null;
  regionRank: number | null;
}

/**
 * What Rankwarden's ranking boards say about one guild, for the guild page.
 *
 * Raider.io's guild profile carries no id, and the boards are keyed by its
 * guild id, so the guild is found in Rankwarden's `guilds` by its folded name,
 * region and realm (`guild_search`). A guild Rankwarden never stored is on no
 * board: every figure is then null, with no further read.
 *
 * - **Boss ranks** from `bosses`: each boss's first 50 guilds on `world` and on
 *   each of `us`, `eu`, `kr`, `tw` — never `cn` — per difficulty.
 * - **Pulls** from the raid boards in `raids`: Raider.io's `numPulls` for each
 *   boss, kept for the top 100 guilds per board and difficulty. The region's
 *   board first, which reaches further down for the guild's own region, then
 *   `world`. Not `bosses.attempts`: on real data it disagrees with the raid
 *   board for more than half of the guilds both list, often as 0.
 *
 * Read on every answer, not cached with the Raider.io parts: a few small
 * documents, and the boards move with every Rankwarden pass.
 */
@Injectable()
export class GuildBoards {
  constructor(private readonly mongo: MongoService) {}

  /** The guild in `guilds`: one, rarely two names folding alike, none when unknown. */
  async stored(key: GuildKey): Promise<StoredGuild[]> {
    return this.mongo
      .collection<GuildDocument>(Collections.Guilds)
      .find(
        {
          searchName: searchNameOf(key.guildName),
          region: key.region,
          'realm.slug': key.realmSlug,
        },
        { projection: { _id: 0, id: 1, logo: 1 }, hint: Indexes.GuildSearch },
      )
      .toArray();
  }

  /** The guild's rank on each boss of `raid`, by boss slug; a boss it is not ranked on is absent. */
  async bossRanks(
    raid: string,
    difficulty: RaidDifficulty,
    region: string,
    ids: readonly number[],
  ): Promise<Map<string, BossRank>> {
    const ranks = new Map<string, BossRank>();
    if (ids.length === 0) return ranks;

    const bosses = await this.mongo
      .collection<BossDocument>(Collections.Bosses)
      .find(
        { raidSlug: raid },
        {
          projection: {
            _id: 0,
            slug: 1,
            [`bossRankings.world.${difficulty}`]: 1,
            [`bossRankings.${region}.${difficulty}`]: 1,
          },
        },
      )
      .toArray();

    const rankOn = (rows: { guildId: number; rank: number }[] | undefined) =>
      rows?.find((row) => ids.includes(row.guildId))?.rank ?? null;

    for (const boss of bosses) {
      const rank: BossRank = {
        worldRank: rankOn(boss.bossRankings?.world?.[difficulty]),
        regionRank: rankOn(boss.bossRankings?.[region]?.[difficulty]),
      };
      if (rank.worldRank !== null || rank.regionRank !== null) ranks.set(boss.slug, rank);
    }

    return ranks;
  }

  /** The guild's pulls on one boss, from its region's raid board or the world's; null when on neither. */
  async pulls(
    raid: string,
    boss: string,
    difficulty: RaidDifficulty,
    region: string,
    ids: readonly number[],
  ): Promise<number | null> {
    if (ids.length === 0) return null;

    const doc = await this.mongo.collection<RaidBoardsDocument>(Collections.Raids).findOne(
      { slug: raid },
      {
        projection: {
          _id: 0,
          [`guilds.${region}.${difficulty}`]: 1,
          [`guilds.world.${difficulty}`]: 1,
        },
      },
    );

    for (const board of [region, 'world']) {
      const row = doc?.guilds?.[board]?.[difficulty]?.find((entry) => ids.includes(entry.guildId));
      const pull = row?.encountersPulled?.find((entry) => entry.slug === boss);
      if (pull && typeof pull.numPulls === 'number') return pull.numPulls;
    }

    return null;
  }
}
