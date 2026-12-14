import { Injectable } from '@nestjs/common';

import type { RatingRow } from '../../characters/entities/character.entity.js';
import { Collections } from '../../database/collections.js';
import { MongoService } from '../../database/mongo.service.js';
import type { PvpSeason } from '../seasons/pvp-season.types.js';
import { currentEntry, type BoardCharacter } from './leaderboard.mapper.js';
import type { LeaderboardEntry } from './leaderboard.types.js';

/** What a ratings row has to carry to become an entry. */
export const ROW_PROJECTION = {
  _id: 0,
  region: 1,
  characterId: 1,
  bracket: 1,
  rating: 1,
  class: 1,
  spec: 1,
} as const;

export type BoardRow = Pick<
  RatingRow,
  'region' | 'characterId' | 'bracket' | 'rating' | 'class' | 'spec'
>;

/**
 * What enrichment needs of a profile, and nothing else. The loadouts come
 * whole, codes included: ~3 a character and ~300 characters of codes, so ~15 KB
 * on a 50-row page before compression (measured on season 42, 2026-11-26).
 */
const PROFILE_PROJECTION = {
  'profile.class.name': 1,
  'profile.spec.name': 1,
  'profile.heroTalentTree': 1,
  'profile.talentLoadouts': 1,
  'profile.realmName': 1,
  'profile.gender': 1,
  'profile.level': 1,
  'profile.race': 1,
} as const;

/**
 * Turns live ratings rows into leaderboard entries: one batch read of
 * `characters` for the whole set (names, records, profiles), then the mapper.
 *
 * Shared by every endpoint that lists live characters — the leaderboard and
 * the title-cutoff list — so an entry looks the same wherever it appears.
 */
@Injectable()
export class BoardEnricher {
  constructor(private readonly mongo: MongoService) {}

  async entries(rows: readonly BoardRow[], season: PvpSeason): Promise<LeaderboardEntry[]> {
    const characters = await this.charactersOf(rows, season);

    return rows.map((row) => currentEntry(row, characters.get(row.characterId), season));
  }

  /**
   * Rows of several regions (a `world` board), each enriched from its own
   * region's characters and measured against its own region's cutoffs —
   * character ids are unique only within a region. One read per region, run
   * together; the rows keep their order.
   */
  async entriesAcross(
    rows: readonly BoardRow[],
    seasons: readonly PvpSeason[],
  ): Promise<LeaderboardEntry[]> {
    const entries = new Array<LeaderboardEntry>(rows.length);

    await Promise.all(
      seasons.map(async (season) => {
        const indexes = rows.flatMap((row, i) => (row.region === season.region ? [i] : []));
        if (indexes.length === 0) return;

        const mapped = await this.entries(
          indexes.map((i) => rows[i]!),
          season,
        );
        indexes.forEach((i, n) => (entries[i] = mapped[n]!));
      }),
    );

    return entries.filter((entry) => entry !== undefined);
  }

  /** The rows' characters, in one read, with only the ladders the rows are on. */
  private async charactersOf(
    rows: readonly Pick<RatingRow, 'characterId' | 'bracket'>[],
    season: PvpSeason,
  ): Promise<Map<number, BoardCharacter>> {
    if (rows.length === 0) return new Map();

    const projection: Record<string, 0 | 1> = {
      _id: 0,
      characterId: 1,
      characterName: 1,
      realmSlug: 1,
      faction: 1,
      profileStatus: 1,
      accountId: 1,
      ...PROFILE_PROJECTION,
    };
    for (const bracket of new Set(rows.map((row) => row.bracket))) {
      projection[`brackets.${bracket}`] = 1;
    }

    const docs = await this.mongo
      .collection<BoardCharacter & { seasonId: number; region: string }>(Collections.Characters)
      .find(
        {
          seasonId: season.seasonId,
          region: season.region,
          characterId: { $in: rows.map((row) => row.characterId) },
        },
        { projection },
      )
      .toArray();

    return new Map(docs.map((doc) => [doc.characterId, doc as BoardCharacter]));
  }
}
