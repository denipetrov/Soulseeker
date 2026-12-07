import type { RewardMount, StoredRewardsBookkeeping } from '../../seasons/season-rewards.js';

/** A class's transmog set for a season: its Elite set where the game marks one. */
export interface PvpRewardSet {
  /** The game's transmog set id, as wowhead and the in-game collection use it. */
  transmogSetId: number;
  name: string;
  /** Whether this is the season's Elite appearance; false where the season has none marked. */
  elite: boolean;
  /**
   * Who can wear it. One class for most seasons; an armour type's classes where
   * the season's sets were per armour type (Battle for Azeroth, early Shadowlands).
   */
  classes: { id: number; name: string }[];
  /** One per appearance, in paper-doll order (head, shoulder, back, chest … feet, weapons). */
  pieces: PvpRewardSetPiece[];
}

/** A slot on the paper doll, as Rankwarden names it. */
export type PvpRewardSlot =
  | 'HEAD'
  | 'SHOULDER'
  | 'BACK'
  | 'CHEST'
  | 'SHIRT'
  | 'TABARD'
  | 'WRIST'
  | 'HANDS'
  | 'WAIST'
  | 'LEGS'
  | 'FEET'
  | 'MAIN_HAND'
  | 'RANGED'
  | 'OFF_HAND';

/** One piece of a set: one appearance, whichever of its items is shown. */
export interface PvpRewardSetPiece {
  slot: PvpRewardSlot;
  /** The game's `ItemAppearance` id. */
  appearanceId: number;
  /** The game's `ItemDisplayInfo` id: what a 3D model viewer is given for the slot. */
  displayId: number;
  /** The appearance's icon on Blizzard's render CDN (56 px), or null where the game has none. */
  icon: string | null;
  /** The items with this appearance in the set, the set's own item first. */
  itemIds: number[];
}

/** One PvP season in the season picker. */
export interface PvpRewardSeason {
  /** Blizzard's PvP season id, as `GET /pvp/seasons` has it. */
  seasonId: number;
  /** "Midnight Season 2". */
  name: string;
  expansion: string;
  /** The season within its expansion, from 1. */
  expansionSeason: number;
  /** The season's name as its titles and gear carry it: "Vicious", "Astral". */
  prefix: string;
}

/** What one PvP season awarded beyond its titles and cutoffs. */
export interface PvpSeasonRewards extends PvpRewardSeason {
  /** The Gladiator mount. Null where the season had none. */
  gladiatorMount: RewardMount | null;
  /** The Vicious mounts, one per faction. Shadowlands on; empty before. */
  viciousMounts: RewardMount[];
  /** One per class (or armour type), ordered by class id. */
  sets: PvpRewardSet[];
  /** True while the season is running and its rewards may still change. */
  provisional: boolean;
}

export interface PvpSeasonRewardsResponse {
  season: PvpSeasonRewards;
  /** With `includeSeasons=true`: every season with rewards, newest first. Null otherwise. */
  seasons: PvpRewardSeason[] | null;
}

/** `pvp_season_rewards`, as Rankwarden stores it. */
export interface PvpSeasonRewardsDocument
  extends Omit<PvpSeasonRewards, 'provisional'>, StoredRewardsBookkeeping {}
