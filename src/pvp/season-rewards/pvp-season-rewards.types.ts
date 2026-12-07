import type { SeasonAchievement } from '../../seasons/season-rewards.js';

/** One PvP season in the season picker. */
export interface PvpRewardSeason {
  /** Blizzard's PvP season id, as `GET /pvp/seasons` has it. */
  seasonId: number;
  /**
   * "Midnight Season 2", as Blizzard labels the season's achievements. Null
   * where nothing names it: the seasons before 27 for now.
   */
  label: string | null;
  /** The label's expansion, "Midnight"; null with the label. */
  expansion: string | null;
}

/** What one PvP season awarded: its titles and mounts, by achievement. */
export interface PvpSeasonRewards extends PvpRewardSeason {
  /** By achievement id, as Rankwarden stores them. */
  achievements: SeasonAchievement[];
  /** True for the running season, whose achievements Rankwarden re-reads until it ends. */
  provisional: boolean;
}

export interface PvpSeasonRewardsResponse {
  season: PvpSeasonRewards;
  /** With `includeSeasons=true`: every season with rewards, newest first. Null otherwise. */
  seasons: PvpRewardSeason[] | null;
}
