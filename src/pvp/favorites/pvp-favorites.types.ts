import type { PvpAlt } from '../../characters/account-alts.service.js';

/**
 * A favorite character as Rankwarden stores it this season: the profile and
 * every ladder it stands on, as an alt shows it, and a little more profile.
 */
export interface PvpFavorite extends Omit<PvpAlt, 'current'> {
  /** The character as it was asked for: `region/realmSlug/name`, lowercased. */
  key: string;
  seasonId: number;
  /** The player account the character is linked to; null when none. */
  accountId: string | null;
  guild: { id: number; name: string } | null;
  /** The active title, as Blizzard names it. */
  title: string | null;
  averageItemLevel: number | null;
  equippedItemLevel: number | null;
  /** When Rankwarden last wrote the character. */
  updatedAt: string | null;
}

export interface PvpFavoritesResponse {
  /** The characters found, in the order asked. */
  characters: PvpFavorite[];
  /**
   * The keys asked for and not found: on no ladder of the region's current
   * season, hidden, or not a character at all.
   */
  notFound: string[];
}
