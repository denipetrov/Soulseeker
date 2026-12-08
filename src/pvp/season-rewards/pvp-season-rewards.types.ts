import type { SeasonAchievement, SeasonMount } from '../../seasons/season-rewards.js';

/** One PvP season in the season picker. */
export interface PvpRewardSeason {
  /** Blizzard's PvP season id, as `GET /pvp/seasons` has it. */
  seasonId: number;
  /**
   * "Midnight Season 2", as Blizzard labels the season's achievements. Null
   * where nothing names it: the seasons before 16 for now.
   */
  label: string | null;
  /** The label's expansion, "Midnight"; null with the label. */
  expansion: string | null;
}

/** A Vicious mount: one per faction, earned by winning rated games at Combatant or above. */
export interface PvpViciousMount extends SeasonMount {
  faction: 'ALLIANCE' | 'HORDE' | null;
}

/** A class allowed to use a piece of gear, as Blizzard names it. */
export interface PvpGearClass {
  id: number;
  name: string;
}

/**
 * One Gladiator or Elite set or arsenal, as Blizzard sells it: one item that
 * teaches every appearance of the set ("Ensemble: Elite Venomous Gladiator's
 * Druid Armor", "Arsenal: Crimson Gladiator's Weapons").
 */
export interface PvpGearItem {
  /** Blizzard's item id of the ensemble or arsenal: for its icon and its appearances. */
  itemId: number;
  name: string;
  /**
   * Who can use it: one class since Dragonflight, an armour type's classes
   * before. Empty for arsenals, which Blizzard does not limit.
   */
  classes: PvpGearClass[];
  /** Every season it was earned in, oldest first: some sets span two ("Legion Season 3 & 4"). */
  seasonIds: number[];
  /** Blizzard's line under the item name, "Midnight Season 2", "Legion Season 3 & 4 Elite"; null if none. */
  description: string | null;
  /** Blizzard's Use text, naming the sets it teaches; null if none. */
  useText: string | null;
}

/** A season's Gladiator and Elite gear, by kind; each list empty where the season had none. */
export interface PvpSeasonGear {
  /** The rated armour, one per class (or armour type): every season. */
  gladiatorSets: PvpGearItem[];
  /** Its Elite look: Legion, and since Dragonflight. */
  eliteSets: PvpGearItem[];
  /** The rated weapons: every season but Legion's. */
  gladiatorWeapons: PvpGearItem[];
  /** Their Elite look: since Dragonflight. */
  eliteWeapons: PvpGearItem[];
}

/** What one PvP season awarded: titles and mounts by achievement, Vicious mounts, and gear. */
export interface PvpSeasonRewards extends PvpRewardSeason {
  /** By achievement id, as Rankwarden stores them. Empty until Rankwarden has read them. */
  achievements: SeasonAchievement[];
  /** Alliance first, then Horde. Empty before Battle for Azeroth Season 1 (26). */
  viciousMounts: PvpViciousMount[];
  gear: PvpSeasonGear;
  /** True for a season not archived yet — the running one — whose rewards are still re-read. */
  provisional: boolean;
}

export interface PvpSeasonRewardsResponse {
  season: PvpSeasonRewards;
  /** With `includeSeasons=true`: every season with rewards, newest first. Null otherwise. */
  seasons: PvpRewardSeason[] | null;
}

/** `mounts`, as Rankwarden stores it: the fields read here. */
export interface MountDocument {
  id: number;
  type: 'vicious';
  name: string;
  faction?: 'ALLIANCE' | 'HORDE' | null;
  creatureDisplayId?: number | null;
  image?: string | null;
  /** Null for a Vicious mount no season awards (sold for a Vicious Saddle). */
  seasonId: number | null;
}

/** `gear`, as Rankwarden stores it: the fields read here. */
export interface GearDocument {
  id: number;
  type: 'gladiator-set' | 'elite-set' | 'gladiator-weapons' | 'elite-weapons';
  name: string;
  classes?: PvpGearClass[];
  seasonIds: number[];
  description?: string | null;
  useText?: string | null;
}
