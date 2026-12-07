import { z } from 'zod';

/**
 * What the PvP and Mythic+ season rewards share: Rankwarden's
 * `pvp_season_rewards` and `mplus_season_rewards`, one document per season,
 * the same in every region (its `src/reward-catalogue/reward-catalogue.entity.ts`).
 */

/** `season=current`, or no `season`: the newest season with rewards. */
export const CURRENT_SEASON = 'current';

/** `includeSeasons=true`: add every season with rewards, for a dropdown. */
export const includeSeasonsSchema = z
  .enum(['true', 'false'])
  .default('false')
  .transform((value) => value === 'true')
  .meta({
    description:
      '`true` adds `seasons`, every season with rewards, newest first, for a season ' +
      'picker. Defaults to `false` (`seasons` is null).',
    example: 'true',
  });

/** A mount, by Blizzard's mount id: the game data and the Web API share it. */
export interface RewardMount {
  mountId: number;
  name: string;
  /** The spell that teaches it, which is what most mount databases link by. */
  spellId: number | null;
  /** `ALLIANCE` / `HORDE` for a faction's half of a pair; null when either can use it. */
  faction: 'ALLIANCE' | 'HORDE' | null;
  /** The achievement that awards it, where one does. Null for most mounts before Legion. */
  achievementId: number | null;
  achievementName: string | null;
  creatureDisplayId: number | null;
  /** A render of the mount from Blizzard's media endpoint. */
  image: string | null;
}

/** Rankwarden's bookkeeping on a reward season: never sent as is. */
export interface StoredRewardsBookkeeping {
  /** `catalogue`: Rankwarden's reviewed file. `runtime`: built by its running service. */
  source: 'catalogue' | 'runtime';
  /** Runtime builds only: when the build became final. Null while it may still change. */
  settledAt?: Date | null;
  endedSeenAt?: Date | null;
  updatedAt: Date;
}

/**
 * Whether a season's rewards may still change: a season Rankwarden built
 * itself, from the game data, that it has not settled yet — the running season,
 * as a rule. A season from Rankwarden's reviewed catalogue is final.
 */
export const isProvisional = (document: StoredRewardsBookkeeping): boolean =>
  document.source === 'runtime' && !document.settledAt;
