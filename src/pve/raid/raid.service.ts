import { Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { BOSS_DIFFICULTIES, type BossDifficulty } from '../../characters/entities/boss.entity.js';
import type { RaidBoardsDocument, RaidRankedGuild } from '../../characters/entities/raid.entity.js';
import type { Env } from '../../config/env.schema.js';
import { Collections } from '../../database/collections.js';
import { MongoService } from '../../database/mongo.service.js';
import { HiddenList } from '../../hidden/hidden-list.service.js';
import { CacheService } from '../../redis/cache.service.js';
import { PveCatalogue, type CatalogueRaid } from '../../seasons/pve-catalogue.service.js';
import { CURRENT_RAID } from '../bosses/dto/bosses-query.dto.js';
import { GuildRefs, type GuildRef } from '../shared/guild-refs.service.js';
import type { RaidQuery } from './dto/raid-query.dto.js';
import type { RaidRanking, RaidResponse } from './raid.types.js';
import { startEarly } from '../../common/utils/start-early.js';
import { isoOrNull } from '../../common/utils/time.js';

/**
 * One raid's board: the top hundred guilds of a region (or `world`) at one
 * difficulty, from the `guilds` boards on Rankwarden's `raids`, each with its
 * guild from `guilds`.
 *
 * The raid itself — name, icon, bosses — comes from the catalogue; the board is
 * one read of the raid document by `slug` (`raid_slug`), projected to that one
 * board, so the other boards (up to fifteen of them, ~180 KB each) are never
 * read. Then the board's guilds through `GuildRefs`, in one read.
 *
 * Without a difficulty, the hardest with guilds in the region, as
 * `GET /pve/bosses` picks it, from each board's length.
 *
 * Cached in Redis per region, raid and difficulty for
 * `RAID_BOARD_CACHE_TTL_SECONDS`.
 */
@Injectable()
export class RaidService {
  private readonly cacheTtlSeconds: number;

  constructor(
    private readonly mongo: MongoService,
    private readonly cache: CacheService,
    private readonly catalogue: PveCatalogue,
    private readonly guildRefs: GuildRefs,
    private readonly hidden: HiddenList,
    config: ConfigService<Env, true>,
  ) {
    this.cacheTtlSeconds = config.get('RAID_BOARD_CACHE_TTL_SECONDS', { infer: true });
  }

  async raid(query: RaidQuery): Promise<RaidResponse> {
    const raid =
      query.raidSlug === CURRENT_RAID
        ? await this.catalogue.currentRaid()
        : await this.catalogue.raid(query.raidSlug);
    if (!raid) {
      throw new NotFoundException({
        message:
          query.raidSlug === CURRENT_RAID
            ? 'No current raid in the catalogue'
            : `No raid ${query.raidSlug} in the catalogue`,
      });
    }

    const key = ['pve:raid', query.region, raid.slug, query.difficulty ?? '-'].join(':');
    // Hidden guilds off the board as it is served, so a cached board follows the
    // list at once; the others keep their ranks as Raider.io gave them. The
    // list is read alongside the board.
    const hiddenRead = startEarly(this.hidden.current());
    const response = await this.cache.getOrLoad(
      key,
      () => this.load(raid, query),
      this.cacheTtlSeconds,
    );
    // The raid header from the catalogue as it is now, so boss icons stored
    // after the board was cached show at once rather than at its expiry.
    const served = { ...response!, raid: raidHeader(raid) };
    const hidden = await hiddenRead;
    if (hidden.guilds.size === 0) return served;

    return {
      ...served,
      guilds: served.guilds.filter((entry) => !hidden.isGuildHidden(entry.guild.id)),
    };
  }

  private async load(raid: CatalogueRaid, query: RaidQuery): Promise<RaidResponse> {
    const { region } = query;
    const difficulty = query.difficulty ?? (await this.hardestRanked(raid.slug, region));
    const doc = await this.mongo.collection<RaidBoardsDocument>(Collections.Raids).findOne(
      { slug: raid.slug },
      {
        projection: {
          _id: 0,
          [`guilds.${region}.${difficulty}`]: 1,
          [`guildsUpdatedAt.${region}.${difficulty}`]: 1,
        },
      },
    );

    const board = [...(doc?.guilds?.[region]?.[difficulty] ?? [])].sort((a, b) => a.rank - b.rank);
    const guildOf = await this.guildRefs.byIds(board.map((row) => row.guildId));

    return {
      region,
      difficulty,
      raid: raidHeader(raid),
      updatedAt: isoOrNull(doc?.guildsUpdatedAt?.[region]?.[difficulty]),
      guilds: board.map((row) => ranking(row, guildOf(row.guildId))),
    };
  }

  /** The hardest difficulty with a guild on the region's board; mythic when none has one. */
  private async hardestRanked(slug: string, region: string): Promise<BossDifficulty> {
    const [ranked] = await this.mongo
      .collection(Collections.Raids)
      .aggregate<Record<BossDifficulty, number>>([
        { $match: { slug } },
        { $limit: 1 },
        {
          $project: {
            _id: 0,
            ...Object.fromEntries(
              BOSS_DIFFICULTIES.map((d) => [
                d,
                { $size: { $ifNull: [`$guilds.${region}.${d}`, []] } },
              ]),
            ),
          },
        },
      ])
      .toArray();

    return BOSS_DIFFICULTIES.find((d) => (ranked?.[d] ?? 0) > 0) ?? 'mythic';
  }
}

function ranking(row: RaidRankedGuild, guild: GuildRef): RaidRanking {
  return {
    rank: row.rank,
    regionRank: row.regionRank ?? null,
    guild,
    ...encountersOf(row),
  };
}

/** A board row's pulls and kills, dates as ISO strings. */
function raidHeader(raid: CatalogueRaid): RaidResponse['raid'] {
  return { slug: raid.slug, name: raid.name, icon: raid.icon, encounters: raid.encounters };
}

export function encountersOf(
  row: Pick<RaidRankedGuild, 'encountersPulled' | 'encountersDefeated'>,
): Pick<RaidRanking, 'encountersPulled' | 'encountersDefeated'> {
  return {
    encountersPulled: (row.encountersPulled ?? []).map((pull) => ({
      encounterId: pull.encounterId ?? null,
      slug: pull.slug,
      numPulls: pull.numPulls ?? null,
      pullStartedAt: isoOrNull(pull.pullStartedAt),
      bestPercent: pull.bestPercent ?? null,
      isDefeated: pull.isDefeated,
    })),
    encountersDefeated: (row.encountersDefeated ?? []).map((kill) => ({
      encounterId: kill.encounterId ?? null,
      slug: kill.slug,
      firstDefeated: isoOrNull(kill.firstDefeated),
      lastDefeated: isoOrNull(kill.lastDefeated),
    })),
  };
}
