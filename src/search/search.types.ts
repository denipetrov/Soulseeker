import type { ProfileStatus } from '../characters/entities/character.entity.js';
import type { SearchType } from './dto/suggestions-query.dto.js';

/**
 * One character suggestion, PvP or Mythic+.
 *
 * Fields a character has not got yet are null rather than absent: a PvP
 * character Rankwarden has not enriched has no class or spec, and Mythic+
 * characters carry no hero talents at all.
 */
export interface CharacterSuggestion {
  characterName: string;
  region: string;
  realmSlug: string;
  realmName: string | null;
  className: string | null;
  /** Blizzard's class id. */
  classId: number | null;
  specName: string | null;
  /** Blizzard's spec id. */
  specId: number | null;
  /** The active spec's hero talent tree. Always null for Mythic+ characters. */
  heroTalents: string | null;
  /** Blizzard's id for that tree. Always null for Mythic+ characters. */
  heroTalentId: number | null;
  raceName: string | null;
  /** Blizzard's race id. */
  raceId: number | null;
  /** Lowercase. Always null for Mythic+ characters: Rankwarden keeps none for them. */
  gender: 'male' | 'female' | null;
  /** Lowercase: `alliance` or `horde`. */
  faction: string | null;
  /**
   * The player account the character is linked to: opaque, shared by the
   * account's characters. Null when linked to none.
   */
  accountId: string | null;
  /**
   * Whether Blizzard still has the character's profile, as Rankwarden last
   * found it: `ok`; `missing` (404: deleted, renamed, moved, or too long
   * without a login); `unparseable` (Blizzard answered something Rankwarden
   * cannot read). Null before Rankwarden first asked, and always for
   * Mythic+ characters, of which Rankwarden keeps no such record. Mark the other two.
   */
  profileStatus: ProfileStatus | null;
}

export interface GuildSuggestion {
  /** Raider.io's guild id: what `POST /pve/favorites` takes in `guilds`. */
  id: number;
  name: string;
  region: string;
  realmSlug: string;
  realmName: string;
  /** Lowercase: `alliance` or `horde`, as on characters; null when not stored. */
  faction: string | null;
  /** A small copy Soulseeker serves (`GuildLogos`); null when the guild has none. */
  logo: string | null;
}

export interface SuggestionsResponse {
  type: SearchType;
  /** The folded prefix that was searched. */
  query: string;
  characters: CharacterSuggestion[];
  /** Always empty for a PvP search. */
  guilds: GuildSuggestion[];
}
