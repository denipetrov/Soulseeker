import type { Region } from '../../blizzard/blizzard.constants.js';

/**
 * A document in Rankwarden's `characters`: one PvP character per season and
 * region, with every ladder they appear on nested inside. Read-only here; the
 * shape is Rankwarden's (`src/leaderboard/entities/character.entity.ts`).
 *
 * Reader rules that bite (Rankwarden handbook, "Rules for readers"):
 * - always filter on `seasonId` and `region`;
 * - a query on `ratings.<bracket>` needs `{ $gt: 0 }`, or characters without
 *   that ladder sort first — prefer the flat `*_ratings` collections for boards;
 * - per-ladder hero talents come from `profile.talentLoadouts`, matched on the
 *   ladder's spec, never from `profile.heroTalentTree`.
 */
export interface NamedRef {
  id: number;
  name: string;
}

/** One chosen PvP talent. The id differs by spec for one talent; `spellId` does not. */
export interface PvpTalent {
  slot: number;
  id: number;
  name: string;
  spellId: number | null;
}

export interface BracketStanding {
  rank: number;
  rating: number;
  /**
   * The rating stored on this ladder before Rankwarden's latest write — sweep
   * or sync — whether or not it changed: equal to `rating` when the character
   * held steady. Null the first time the character appears on the ladder, and
   * absent on documents written before Rankwarden began recording it.
   */
  previousRating?: number | null;
  played: number;
  won: number;
  lost: number;
  fetchedAt: Date;
}

export interface CharacterProfile {
  race: NamedRef;
  class: NamedRef;
  spec: NamedRef | null;
  heroTalentTree: NamedRef | null;
  talentLoadouts: {
    spec: NamedRef;
    talentLoadoutCode: string | null;
    heroTalentTree: NamedRef | null;
    /**
     * The spec's chosen PvP talents, in slot order (Rankwarden 2b07fb8). Absent
     * on a document whose specs Rankwarden last fetched before it stored them.
     */
    pvpTalents?: PvpTalent[];
  }[];
  level: number;
  gender: string | null;
  guild: NamedRef | null;
  realmName: string | null;
  title: string | null;
  averageItemLevel: number | null;
  equippedItemLevel: number | null;
  lastLoginAt: Date | null;
}

export interface CharacterDocument {
  seasonId: number;
  region: Region;
  /** Blizzard's character id. Not Raider.io's. */
  characterId: number;
  characterType: 'PvP';
  characterName: string;
  /** `characterName` folded by spirit-link's `searchNameOf`; indexed as `character_search`. */
  searchName: string;
  realmId: number;
  realmSlug: string;
  faction: 'ALLIANCE' | 'HORDE' | null;
  /** Keyed by ladder name: `3v3`, `shuffle-mage-fire`, … */
  brackets: Record<string, BracketStanding>;
  /** Ladder name → rating; a mirror of `brackets` for one wildcard index. */
  ratings: Record<string, number>;
  updatedAt: Date;
  /** Absent until Rankwarden has enriched the character. */
  profile?: CharacterProfile;
  profileStatus?: ProfileStatus;
  /**
   * Hidden from readers (Rankwarden's `POST /hidden`). The `*_ratings` rows
   * and the archive carry none: readers check the character, or the list.
   */
  hidden?: boolean;
  /**
   * The player account the character belongs to (Rankwarden's `account_links`,
   * from Soulseeker's Battle.net logins): an opaque id, safe to show, shared by
   * the account's characters. Null or absent when linked to none. Indexed,
   * partially, as `character_account`.
   */
  accountId?: string | null;
  profileFetchedAt?: Date;
  specsFetchedAt?: Date;
}

/** A row in one of the flat `*_ratings` collections: one rating on one ladder. */
export interface RatingRow {
  seasonId: number;
  region: Region;
  bracket: string;
  characterId: number;
  rating: number;
  fetchedAt: Date;
  /**
   * Class and spec slugs (`deathknight`, `unholy`). From the ladder name on
   * Shuffle and Blitz, so always set there; from the enriched profile on 2v2,
   * 3v3 and RBG, so null until Rankwarden has enriched the character.
   * Indexed as `class_board` and `spec_board`.
   */
  class: string | null;
  spec: string | null;
}

/**
 * A row of Rankwarden's `archive_entries`: a final standing in a finished
 * season, self-contained (it does not point into the live collections, which
 * may have been purged). Top 5,000 per ladder; Shuffle and Blitz per spec only.
 */
export interface ArchiveEntry {
  seasonId: number;
  region: Region;
  bracket: string;
  characterId: number;
  characterName: string;
  realmId: number;
  realmSlug: string;
  faction: 'ALLIANCE' | 'HORDE' | null;
  rank: number;
  rating: number;
  played: number;
  won: number;
  lost: number;
}

/** Rankwarden's last read of a character's Blizzard profile (`characters.profileStatus`). */
export type ProfileStatus = 'ok' | 'missing' | 'unparseable';
