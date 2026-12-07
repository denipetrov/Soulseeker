import type { RewardMount, StoredRewardsBookkeeping } from '../../seasons/season-rewards.js';

/** What a Mythic+ season achievement stands for. */
export type MplusRewardTier =
  | 'explorer'
  | 'conqueror'
  | 'master'
  | 'hero'
  | 'legend'
  | 'myth'
  /** The top 0.1% title, e.g. "Umbral Hero: Midnight Season 1". */
  | 'title'
  /** A season's extra mount for the top end, e.g. "Umbral Champion: Midnight Season 1". */
  | 'champion';

/** One season achievement and what it awards. */
export interface MplusReward {
  achievementId: number;
  achievementName: string;
  tier: MplusRewardTier;
  /** Blizzard's own wording: "Title: The Umbral", "Mount: Breath of Blight". */
  description: string;
  title: string | null;
  mount: RewardMount | null;
  /** An item reward that is not a mount. */
  item: { id: number; name: string } | null;
}

/** One Mythic+ season in the season picker. */
export interface MplusRewardSeason {
  /** The season's slug, as `GET /pve/mplus-seasons` has it. */
  slug: string;
  /** "Midnight Season 2". */
  name: string;
  expansion: string;
  /** The season within its expansion, from 1. */
  expansionSeason: number;
}

/** What one Mythic+ season's achievements awarded: titles and mounts. */
export interface MplusSeasonRewards extends MplusRewardSeason {
  /** In tier order: explorer to myth, then the title and champion rewards. */
  rewards: MplusReward[];
  /** True while the season is running and its rewards may still change. */
  provisional: boolean;
}

export interface MplusSeasonRewardsResponse {
  season: MplusSeasonRewards;
  /** With `includeSeasons=true`: every season with rewards, newest first. Null otherwise. */
  seasons: MplusRewardSeason[] | null;
}

/** `mplus_season_rewards`, as Rankwarden stores it. */
export interface MplusSeasonRewardsDocument
  extends Omit<MplusSeasonRewards, 'provisional'>, StoredRewardsBookkeeping {}
