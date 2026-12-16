import { z } from 'zod';

/**
 * What the PvP and Mythic+ season rewards share. Rankwarden keeps them with
 * the seasons themselves, as Blizzard describes them: one achievement per
 * reward, with the title, mount or item it gives (its
 * `src/rewards/season-achievement.entity.ts`).
 *
 * - PvP: `achievements` on `season_state` (the live season) and
 *   `archive_seasons` (finished ones), per region but the same in every
 *   region. Seasons before 27, which Blizzard does not serve, are written from
 *   Rankwarden's own data (`achievementsSource: 'static'`).
 * - Mythic+: `mplus_seasons.rewards.achievements`.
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

/** A mount, with what a page needs to show it. */
export interface SeasonMount {
  /** Blizzard's mount id. */
  id: number;
  name: string;
  /** The mount's model: what a 3D viewer takes. Null if Blizzard lists none. */
  creatureDisplayId: number | null;
  /** The model's render on Blizzard's CDN (public). Null if Blizzard has none. */
  image: string | null;
}

/** One achievement a season awards something for: a title, a mount, or another item. */
export interface SeasonAchievement {
  /** Null only for a legacy season's title no achievement belongs to (TBC Season 1's Gladiator). */
  achievementId: number | null;
  /** As Blizzard names it: "Gladiator: Midnight Season 2". */
  name: string;
  /** Blizzard's wording of the reward: "Seasonal Character Title: Gladiator". Null where it has none. */
  reward: string | null;
  /** The title it gives, where the reward names one. */
  title: string | null;
  mount: SeasonMount | null;
  /** The reward item as Blizzard gives it, a mount's own item included. */
  item: { id: number; name: string } | null;
}

/** As Rankwarden stores an achievement; every field optional, so a partial one cannot break a page. */
export type StoredSeasonAchievement = Partial<SeasonAchievement>;

/** A stored mount, the answer's fields only; null for none. */
export function seasonMountOf(mount: Partial<SeasonMount> | null | undefined): SeasonMount | null {
  if (!mount || typeof mount.id !== 'number') return null;

  return {
    id: mount.id,
    name: mount.name ?? '',
    creatureDisplayId: mount.creatureDisplayId ?? null,
    image: mount.image ?? null,
  };
}

/** The answer's fields only: anything Rankwarden adds later stays out until it is added here. */
export function seasonAchievementOf(stored: StoredSeasonAchievement): SeasonAchievement {
  const item = stored.item;

  return {
    achievementId: stored.achievementId ?? null,
    name: stored.name ?? '',
    reward: stored.reward ?? null,
    title: stored.title ?? null,
    mount: seasonMountOf(stored.mount),
    item: item ? { id: item.id, name: item.name } : null,
  };
}
