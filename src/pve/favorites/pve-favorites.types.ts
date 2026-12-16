import type { MplusAlt } from '../../characters/account-alts.service.js';
import type { BossDifficulty } from '../../characters/entities/boss.entity.js';
import type { RaidEncounter } from '../../seasons/pve-catalogue.service.js';
import type { RaidKill, RaidPull } from '../raid/raid.types.js';

/** A favorite character as Rankwarden stores it on its region's current Mythic+ board. */
export interface MplusFavorite extends Omit<MplusAlt, 'current'> {
  /** The character as it was asked for: `region/realmSlug/name`, lowercased. */
  key: string;
  /** The player account the character is linked to; null when none. */
  accountId: string | null;
  /** Raider.io's character id, for links to raider.io. */
  rioCharacterId: number | null;
  /** When Rankwarden last wrote the character. */
  updatedAt: string | null;
}

/** A favorite guild's place on the current raid's boards at one difficulty. */
export interface GuildRaidStanding {
  difficulty: BossDifficulty;
  /** Bosses killed, of `raid.encounters`. */
  bossesDefeated: number;
  /** On the `world` board; null when not in its top hundred. */
  worldRank: number | null;
  /** In the guild's own region; null when on neither board. */
  regionRank: number | null;
  encountersPulled: RaidPull[];
  encountersDefeated: RaidKill[];
}

export interface GuildFavorite {
  /** Raider.io's guild id, as asked for. */
  id: number;
  name: string;
  region: string;
  realmSlug: string;
  realmName: string;
  /** Lowercase: `alliance` or `horde`. */
  faction: string | null;
  logo: string | null;
  /**
   * On the current raid, hardest difficulty first, only those where the guild
   * is on a board (the top hundred of `world` or its region): empty for a
   * guild on none.
   */
  progress: GuildRaidStanding[];
}

export interface PveFavoritesResponse {
  /** The raid `progress` is on: the catalogue's current raid; null when it has none. */
  raid: { slug: string; name: string; icon: string | null; encounters: RaidEncounter[] } | null;
  /** The characters found, in the order asked. */
  characters: MplusFavorite[];
  /** The guilds found, in the order asked. */
  guilds: GuildFavorite[];
  /**
   * What was asked for and not found: characters on no current Mythic+ board,
   * guilds Rankwarden never stored, and hidden players and guilds.
   */
  notFound: { characters: string[]; guilds: number[] };
}
