import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Filter } from 'mongodb';

import type { MplusCharacterDocument } from '../../characters/entities/mplus-character.entity.js';
import type { Env } from '../../config/env.schema.js';
import { Collections, MplusBoardIndexes } from '../../database/collections.js';
import { MongoService } from '../../database/mongo.service.js';
import { allSpecs, classSlugOf, specSlugOf } from '../../pvp/specs.js';
import {
  scoreTierList,
  TOP_ROWS,
  type SpecGroup,
  type SpecRef,
} from '../../pvp/tier-list/tier-list.scoring.js';
import { RAIDERIO_REGIONS } from '../../raiderio/raiderio.constants.js';
import { CacheService } from '../../redis/cache.service.js';
import { PveCatalogue } from '../../seasons/pve-catalogue.service.js';
import { WORLD } from '../bosses/dto/bosses-query.dto.js';
import { CURRENT_SEASON, MplusSeasonResolver } from '../shared/mplus-season.resolver.js';
import type { PveTierListQuery } from './dto/pve-tier-list-query.dto.js';
import type { PveTierListResponse } from './pve-tier-list.types.js';

/**
 * Keystone Master: the Mythic+ counterpart of the PvP tier list's 1500 rating.
 * The season's own Keystone Master score is used (`keystoneMasterScore`, from
 * Raider.io's keystone-title cutoffs), so a season that rescales scores moves
 * the floor with it; this is the fallback where none is recorded.
 */
export const MPLUS_MIN_SCORE = 2_000;

/**
 * How good each spec is in the current Mythic+ season, as S to D tiers, by the
 * PvP tier list's own rules and scoring (`tier-list.scoring.ts`): top tier
 * density 45, representation 35, average score 20, the average weighed by
 * count, and the tier lines moved to the widest score drops.
 *
 * The board is `mplus_characters` by `mythicScore`, each character counted for
 * its profile spec. Two reads, together:
 * - the top 5,000 characters' class and spec — through `mplus_score_board`,
 *   the regions merged in score order on `world` — every character, as the
 *   leaderboard lists them (all are fully covered at that depth);
 * - every **fully covered** character at or above the season's Keystone
 *   Master score (2000 so far; `MPLUS_MIN_SCORE` when the season has none),
 *   grouped by spec with count and mean score, through `mplus_covered_board`.
 *   A partially covered character's score is a partial sum (443 on average
 *   over one dungeon, against 3,691 over all eight), so counting them would
 *   rank specs by Rankwarden's coverage, not by how they play.
 *
 * Every spec of the spec table (`allSpecs`) is listed; a class or spec id the
 * table lacks cannot be named, so it is logged and left out. Cached for
 * `TIER_LIST_CACHE_TTL_SECONDS`.
 */
@Injectable()
export class PveTierListService {
  private readonly logger = new Logger(PveTierListService.name);
  private readonly cacheTtlSeconds: number;

  constructor(
    private readonly mongo: MongoService,
    private readonly cache: CacheService,
    private readonly seasons: MplusSeasonResolver,
    private readonly catalogue: PveCatalogue,
    config: ConfigService<Env, true>,
  ) {
    this.cacheTtlSeconds = config.get('TIER_LIST_CACHE_TTL_SECONDS', { infer: true });
  }

  async tierList(query: PveTierListQuery): Promise<PveTierListResponse> {
    const { slug: season } = await this.seasons.resolve(query.region, CURRENT_SEASON);

    const list = await this.cache.getOrLoad(
      // v2: entries gained role, baseScore and modifier.
      `pve:tiers:v2:${query.region}:${season}`,
      () => this.compute(query.region, season),
      this.cacheTtlSeconds,
    );

    if (!list) {
      throw new NotFoundException({
        message: `No Mythic+ characters with a known spec yet for ${season} in ${query.region}`,
      });
    }

    return list;
  }

  private async compute(region: string, season: string): Promise<PveTierListResponse | null> {
    const characters = this.mongo.collection<MplusCharacterDocument>(Collections.MplusCharacters);
    const scope = region === WORLD ? 'world' : 'region';
    const seasonEntry = await this.catalogue.mplusSeason(season);
    const minScore = seasonEntry?.keystoneMasterScore ?? MPLUS_MIN_SCORE;
    const inRegion: Filter<MplusCharacterDocument> =
      region === WORLD
        ? { region: { $in: [...RAIDERIO_REGIONS] } }
        : { region: region as MplusCharacterDocument['region'] };
    const covered: Filter<MplusCharacterDocument> = {
      season,
      isFullyCovered: true,
      mythicScore: { $gte: minScore },
    };
    if (region !== WORLD) covered.region = inRegion.region;

    const [top, grouped] = await Promise.all([
      characters
        .find(
          { season, ...inRegion },
          {
            projection: { _id: 0, 'profile.classId': 1, 'profile.specId': 1 },
            hint: MplusBoardIndexes.live.score[scope],
          },
        )
        .sort({ mythicScore: -1 })
        .limit(TOP_ROWS)
        .toArray(),
      characters
        .aggregate<{ _id: { classId: number; specId: number | null }; count: number; avg: number }>(
          [
            { $match: covered },
            {
              $group: {
                _id: { classId: '$profile.classId', specId: '$profile.specId' },
                count: { $sum: 1 },
                avg: { $avg: '$mythicScore' },
              },
            },
          ],
          { hint: MplusBoardIndexes.live.covered[scope] },
        )
        .toArray(),
    ]);

    // Rankwarden stores ids, not slugs: an id the spec table lacks cannot be
    // scored, so it is logged rather than dropped unseen.
    const unknown = new Set<string>();
    const slugsOf = (classId: number, specId: number | null) => {
      const cls = classSlugOf(classId);
      const spec = specSlugOf(specId);
      if (specId !== null && (!cls || !spec)) unknown.add(`${classId}/${specId}`);
      return { cls, spec };
    };
    const refs: SpecRef[] = top.map(({ profile }) => {
      const { cls, spec } = slugsOf(profile.classId, profile.specId);
      return { class: cls, spec };
    });
    const groups: SpecGroup[] = grouped.flatMap(({ _id, count, avg }) => {
      const { cls, spec } = slugsOf(_id.classId, _id.specId);
      return cls && spec ? [{ class: cls, spec, count, averageRating: avg }] : [];
    });
    if (unknown.size > 0) {
      this.logger.warn(
        `${region} ${season} has class/spec ids missing from the spec table, not scored: ` +
          [...unknown].join(', '),
      );
    }

    const specs = scoreTierList(refs, groups, allSpecs(), minScore);
    if (specs.length === 0) return null;

    return {
      region,
      season,
      seasonName: seasonEntry?.name ?? null,
      computedAt: new Date().toISOString(),
      minScore,
      topRows: refs.length,
      topClassified: refs.filter((ref) => ref.class && ref.spec).length,
      classified: groups.reduce((sum, group) => sum + group.count, 0),
      specs,
    };
  }
}
