import { Injectable } from '@nestjs/common';
import type { Filter } from 'mongodb';

import type {
  CharacterDocument,
  ProfileStatus,
} from '../../characters/entities/character.entity.js';
import {
  mplusCharacterKey,
  type MplusCharacterDocument,
} from '../../characters/entities/mplus-character.entity.js';
import { Collections } from '../../database/collections.js';
import { MongoService } from '../../database/mongo.service.js';
import { HiddenList } from '../../hidden/hidden-list.service.js';
import { CurrentSeasons } from '../../seasons/current-seasons.service.js';
import type { AccountCharacter } from './bnet-accounts.store.js';

/** One ladder the character stands on, as `/pvp/character`'s `brackets` name it. */
export interface AccountPvpBracket {
  /** Ladder name: `3v3`, `shuffle-mage-fire`, … */
  bracket: string;
  rating: number;
  /** The rating before Rankwarden's latest write; null on a first appearance. */
  previousRating: number | null;
  rank: number | null;
  played: number;
  won: number;
  lost: number;
}

/** The character's current PvP season, from Rankwarden's `characters`. */
export interface AccountPvp {
  seasonId: number;
  /**
   * Whether Blizzard still has the character's profile, as Rankwarden last
   * found it: `ok`; `missing` (404: deleted, renamed, moved, or too long
   * without a login); `unparseable` (Blizzard answered something Rankwarden
   * cannot read). Null before Rankwarden first asked. Mark the other two.
   */
  profileStatus: ProfileStatus | null;
  /** Highest rating first. */
  brackets: AccountPvpBracket[];
}

/** One dungeon's best run, as Rankwarden folds it. */
export interface AccountMplusRun {
  dungeon: { id: number; name: string; slug: string; shortName: string | null };
  keystoneRunId: number;
  mythicLevel: number;
  score: number;
  clearTimeMs: number;
  timeRemainingMs: number | null;
  numChests: number | null;
  completedAt: string;
  specId: number | null;
  role: string;
}

/** The character's current Mythic+ season, from Rankwarden's `mplus_characters`. */
export interface AccountMplus {
  /** Raider.io season slug, e.g. `season-mn-2`. */
  season: string;
  mythicScore: number;
  /** The score before Rankwarden's latest write; null on a first write. */
  previousMythicScore: number | null;
  dungeonsCovered: number;
  /** Whether `mythicScore` covers every dungeon of the season. */
  isFullyCovered: boolean;
  /** Best run per dungeon, highest score first. */
  bestRuns: AccountMplusRun[];
}

export interface AccountCharacterWithStandings extends AccountCharacter {
  /**
   * Whether Soulseeker's character pages know the character: it is on a
   * current PvP ladder or Mythic+ board and not hidden. When false, the front
   * end offers no link to its pages.
   */
  accessible: boolean;
  /** Null when the character is on no current PvP ladder. */
  pvp: AccountPvp | null;
  /** Null when the character is on no current Mythic+ board. */
  mplus: AccountMplus | null;
}

type PvpDoc = Pick<
  CharacterDocument,
  'region' | 'characterId' | 'seasonId' | 'brackets' | 'profileStatus'
>;
type MplusDoc = Pick<
  MplusCharacterDocument,
  | 'key'
  | 'season'
  | 'mythicScore'
  | 'previousMythicScore'
  | 'dungeonsCovered'
  | 'isFullyCovered'
  | 'dungeonRuns'
>;

export function accountPvpOf(doc: PvpDoc): AccountPvp {
  const brackets = Object.entries(doc.brackets ?? {})
    .filter(([, standing]) => standing.rating > 0)
    .map(([bracket, standing]) => ({
      bracket,
      rating: standing.rating,
      previousRating: standing.previousRating ?? null,
      rank: standing.rank ?? null,
      played: standing.played,
      won: standing.won,
      lost: standing.lost,
    }))
    .sort((a, b) => b.rating - a.rating || a.bracket.localeCompare(b.bracket));

  return { seasonId: doc.seasonId, profileStatus: doc.profileStatus ?? null, brackets };
}

export function accountMplusOf(doc: MplusDoc): AccountMplus {
  return {
    season: doc.season,
    mythicScore: doc.mythicScore,
    previousMythicScore: doc.previousMythicScore ?? null,
    dungeonsCovered: doc.dungeonsCovered,
    isFullyCovered: doc.isFullyCovered,
    bestRuns: (doc.dungeonRuns ?? []).map((run) => ({
      dungeon: {
        id: run.dungeon.id,
        name: run.dungeon.name,
        slug: run.dungeon.slug,
        shortName: run.dungeon.shortName ?? null,
      },
      keystoneRunId: run.keystoneRunId,
      mythicLevel: run.mythicLevel,
      score: run.score,
      clearTimeMs: run.clearTimeMs,
      timeRemainingMs: run.timeRemainingMs ?? null,
      numChests: run.numChests ?? null,
      completedAt: new Date(run.completedAt).toISOString(),
      specId: run.specId ?? null,
      role: run.role,
    })),
  };
}

const pvpKey = (region: string, characterId: number) => `${region}/${characterId}`;

/**
 * Crosses a Battle.net account's characters with what Rankwarden holds for
 * the current seasons: the PvP ladders in `characters` (matched on region and
 * Blizzard's character id, which survives renames) and the Mythic+ board in
 * `mplus_characters` (matched on region, realm and name, as Raider.io keeps
 * no Blizzard id). Two indexed reads per request, never cached: ratings move
 * every hour, and the list itself is cached already.
 *
 * A hidden player is treated as unknown: not accessible, no data, as every
 * public page treats it.
 */
@Injectable()
export class AccountStandings {
  constructor(
    private readonly mongo: MongoService,
    private readonly seasons: CurrentSeasons,
    private readonly hidden: HiddenList,
  ) {}

  async of(characters: readonly AccountCharacter[]): Promise<AccountCharacterWithStandings[]> {
    if (characters.length === 0) return [];

    const hidden = await this.hidden.current();
    const visible = characters.filter(
      (character) => !hidden.isCharacterHidden(character.region, character.realm, character.name),
    );

    const [pvp, mplus] = await Promise.all([this.pvp(visible), this.mplus(visible)]);

    return characters.map((character) => {
      const ownPvp = pvp.get(pvpKey(character.region, character.id)) ?? null;
      const ownMplus =
        mplus.get(mplusCharacterKey(character.region, character.realm, character.name)) ?? null;
      const shown = visible.includes(character);

      return {
        ...character,
        accessible: shown && (ownPvp !== null || ownMplus !== null),
        pvp: shown ? ownPvp : null,
        mplus: shown ? ownMplus : null,
      };
    });
  }

  private async pvp(characters: readonly AccountCharacter[]): Promise<Map<string, AccountPvp>> {
    const seasons = await this.seasons.pvpSeasons();
    const clauses: Filter<CharacterDocument>[] = seasons.flatMap(({ region, seasonId }) => {
      const ids = characters.filter((c) => c.region === region).map((c) => c.id);
      return ids.length > 0 ? [{ seasonId, region, characterId: { $in: ids } }] : [];
    });
    if (clauses.length === 0) return new Map();

    const docs = await this.mongo
      .collection<CharacterDocument>(Collections.Characters)
      .find(
        { $or: clauses, hidden: { $ne: true } },
        {
          projection: {
            _id: 0,
            region: 1,
            characterId: 1,
            seasonId: 1,
            brackets: 1,
            profileStatus: 1,
          },
        },
      )
      .toArray();

    return new Map(
      docs.map((doc) => [pvpKey(doc.region, doc.characterId), accountPvpOf(doc as PvpDoc)]),
    );
  }

  private async mplus(characters: readonly AccountCharacter[]): Promise<Map<string, AccountMplus>> {
    const seasons = await this.seasons.mplusSeasons();
    const clauses: Filter<MplusCharacterDocument>[] = seasons.flatMap(({ region, season }) => {
      const keys = characters
        .filter((c) => c.region === region)
        .map((c) => mplusCharacterKey(c.region, c.realm, c.name));
      return keys.length > 0 ? [{ season, key: { $in: keys } }] : [];
    });
    if (clauses.length === 0) return new Map();

    const docs = await this.mongo
      .collection<MplusCharacterDocument>(Collections.MplusCharacters)
      .find(
        { $or: clauses, hidden: { $ne: true } },
        {
          projection: {
            _id: 0,
            key: 1,
            season: 1,
            mythicScore: 1,
            previousMythicScore: 1,
            dungeonsCovered: 1,
            isFullyCovered: 1,
            dungeonRuns: 1,
          },
        },
      )
      .toArray();

    return new Map(docs.map((doc) => [doc.key, accountMplusOf(doc as MplusDoc)]));
  }
}
