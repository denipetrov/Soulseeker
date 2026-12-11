import type { SeasonAchievement, StoredSeasonAchievement } from '../../seasons/season-rewards.js';
import type { RaidRewards, RewardRaid } from './raid-rewards.types.js';

/** One Mythic+ season in the season picker. */
export interface MplusRewardSeason {
  /** The season's slug, as `GET /pve/mplus-seasons` has it. */
  slug: string;
  /** Raider.io's name, as on `GET /pve/mplus-seasons`: "MN Season 2". */
  name: string;
  /** Blizzard's label, from the PvP season that opened with it: "Midnight Season 2". */
  label: string | null;
  /** The expansion, in Blizzard's numbering (11 Midnight), as `GET /pve/mplus-seasons` has it. */
  expansionId: number | null;
}

/** What one Mythic+ season's achievements awarded: titles and mounts. */
export interface MplusSeasonRewards extends MplusRewardSeason {
  /** By achievement id, as Rankwarden stores them: the Keystone tiers and the top titles. */
  achievements: SeasonAchievement[];
  /** The PvP season that opened with it, whose label it carries. */
  pvpSeasonId: number | null;
  /** True until Rankwarden's archive has read the finished season: they may still change. */
  provisional: boolean;
}

export interface MplusSeasonRewardsResponse {
  season: MplusSeasonRewards;
  /** With `includeSeasons=true`: every season with rewards, newest first. Null otherwise. */
  seasons: MplusRewardSeason[] | null;
  /** With `raid`: what that raid awards. Null otherwise. */
  raid: RaidRewards | null;
  /** With `includeRaids=true`: every raid with rewards, newest first. Null otherwise. */
  raids: RewardRaid[] | null;
}

/** `mplus_seasons`, the fields read here. */
export interface MplusSeasonRewardsDocument {
  slug: string;
  name: string;
  expansionId: number;
  starts?: Record<string, Date>;
  /** Rankwarden's `MplusSeasonRewards`: what Blizzard says the season awards. */
  rewards?: {
    status?: 'ok' | 'missing' | 'failed' | 'unavailable';
    pvpSeasonId?: number | null;
    label?: string | null;
    achievements?: StoredSeasonAchievement[];
    finalised?: boolean;
  };
}
