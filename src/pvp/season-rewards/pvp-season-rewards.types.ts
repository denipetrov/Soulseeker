import type { SeasonAchievement, SeasonMount } from '../../seasons/season-rewards.js';
import type { PvpRewardRank } from './pvp-reward-rank.js';

/** A PvP season's achievement, with the rank it stands for. */
export interface PvpSeasonAchievement extends SeasonAchievement {
  /** Null for an achievement that is no rank, such as a legacy mount's. */
  rank: PvpRewardRank | null;
}

/** One PvP season in the season picker. */
export interface PvpRewardSeason {
  /** Blizzard's PvP season id, as `GET /pvp/seasons` has it. */
  seasonId: number;
  /**
   * The season's name as its gear and titles carry it: "Wrathful", "Venomous".
   * Null for the first season, plain "Gladiator".
   */
  label: string | null;
  /**
   * The expansion, in Blizzard's numbering (1 The Burning Crusade … 11
   * Midnight), as `mplus_seasons` has it. Null while Rankwarden has not set it.
   */
  expansionId: number | null;
}

/** A Vicious mount: one per faction, earned by winning rated games at Combatant or above. */
export interface PvpViciousMount extends SeasonMount {
  faction: 'ALLIANCE' | 'HORDE' | null;
  /**
   * The item that teaches the mount, for a Wowhead link (`/item=<id>`), as a
   * Gladiator mount's `item.id`. Null where Rankwarden does not know it: then
   * see `itemCandidateIds`.
   */
  itemId: number | null;
  /**
   * When `itemId` is null because Blizzard cannot tell a pair's items apart
   * (same name, no faction on either: every pair since Dragonflight that
   * Rankwarden placed itself, season 42's included), both items, ascending; one
   * is the other side's. Empty otherwise.
   */
  itemCandidateIds: number[];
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
  /** Blizzard's item id of the ensemble, arsenal or tabard: for its icon and its appearances. */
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
  /** The side it is for: some seasons' tabards come one per faction. Null when either can use it. */
  faction: 'ALLIANCE' | 'HORDE' | null;
}

/**
 * A season's Gladiator and Elite gear, by kind; each list empty where the season
 * had none. One look per class: a Gladiator set or arsenal an Elite one replaces
 * is left out, so `gladiatorSets` and `gladiatorWeapons` are empty in a season
 * with Elite gear for every class.
 */
export interface PvpSeasonGear {
  /** The rated armour, one per class (or armour type): every season, less the classes `eliteSets` covers. */
  gladiatorSets: PvpGearItem[];
  /** Its Elite look: Legion, and since Dragonflight. */
  eliteSets: PvpGearItem[];
  /** The rated weapons: every season but Legion's; empty where `eliteWeapons` has one. */
  gladiatorWeapons: PvpGearItem[];
  /** Their Elite look: since Dragonflight. */
  eliteWeapons: PvpGearItem[];
  /**
   * The Gladiator tabard: from Wrath of the Lich King Season 2 (6), with gaps
   * (none for 9–12, 19, 20); one per faction in some seasons, Alliance first.
   */
  gladiatorTabards: PvpGearItem[];
}

/** What one PvP season awarded: titles and mounts by achievement, Vicious mounts, and gear. */
export interface PvpSeasonRewards extends PvpRewardSeason {
  /** By achievement id, as Rankwarden stores them. Empty until Rankwarden has read them. */
  achievements: PvpSeasonAchievement[];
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
  /** Absent on a mount stored before Rankwarden read items. */
  itemId?: number | null;
  itemCandidateIds?: number[];
  faction?: 'ALLIANCE' | 'HORDE' | null;
  creatureDisplayId?: number | null;
  image?: string | null;
  /** Null for a Vicious mount no season awards (sold for a Vicious Saddle). */
  seasonId: number | null;
}

/** `gear`, as Rankwarden stores it: the fields read here. */
export interface GearDocument {
  id: number;
  type: 'gladiator-set' | 'elite-set' | 'gladiator-weapons' | 'elite-weapons' | 'gladiator-tabard';
  name: string;
  /** Its season's word, from its name: "Notorious". Null for the first season's plain "Gladiator's". */
  label?: string | null;
  faction?: 'ALLIANCE' | 'HORDE' | null;
  classes?: PvpGearClass[];
  seasonIds: number[];
  description?: string | null;
  useText?: string | null;
}
