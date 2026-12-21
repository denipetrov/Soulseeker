import type { ProfileStatus } from '../../characters/entities/character.entity.js';
import type { Region } from '../../blizzard/blizzard.constants.js';
import type { Cutoff } from '../seasons/pvp-season.types.js';
import type { PvpBoard } from '../world.js';
import type { LeaderboardBracket } from './dto/leaderboard-query.dto.js';
import type { Role, SubRole } from '../roles.js';

/**
 * One row of a leaderboard.
 *
 * The first block is always present, though any of it may be null while
 * Rankwarden has not finished with the character. The second is filled for
 * the current season only — archived rows carry no profile — and is absent
 * from archived rows rather than null.
 */
export interface LeaderboardEntry {
  /** The character's region: on a `world` board, what tells two realms of one name apart. */
  region: Region;
  characterId: number;
  characterName: string | null;
  realmSlug: string | null;
  /** The ladder the row is on: `3v3`, or `shuffle-mage-fire` on a Shuffle board. */
  bracket: string;
  rating: number;
  /** Blizzard's rank on that ladder; on an all-specs board it is the rank within the spec. */
  rank: number | null;
  played: number | null;
  won: number | null;
  lost: number | null;
  /** Lowercase: `alliance` or `horde`. */
  faction: string | null;
  /**
   * The rating reaches the season's title cutoff for this ladder (and faction,
   * where split) in the character's own region.
   */
  inTitleRange: boolean;

  /**
   * The rating on this ladder before Rankwarden's latest write, as stored on
   * `characters`: equal to `rating` when nothing moved, null on the character's
   * first appearance on the ladder. Current season only, like the fields below;
   * the front end compares it with `rating` to show movement.
   */
  previousRating?: number | null;
  class?: string | null;
  /** Blizzard's class id for `class`. */
  classId?: number | null;
  spec?: string | null;
  /** Blizzard's spec id for `class` and `spec`, as `/pve` answers carry it. */
  specId?: number | null;
  gender?: string | null;
  /** The hero talent tree's name, on this ladder (its spec's loadout on Shuffle and Blitz). */
  heroTalents?: string | null;
  /** Blizzard's id for that tree. */
  heroTalentId?: number | null;
  level?: number | null;
  /**
   * Whether Blizzard still has the character's profile, as Rankwarden last
   * found it: `ok`; `missing` (404: deleted, renamed, moved, or too long
   * without a login); `unparseable` (Blizzard answered something Rankwarden
   * cannot read). Null before Rankwarden first asked. Mark the other two.
   */
  profileStatus?: ProfileStatus | null;
  race?: string | null;
  /** Blizzard's race id. */
  raceId?: number | null;
  /** The realm's display name (`Tarren Mill`); `realmSlug` is the slug. */
  realmName?: string | null;
  /**
   * The player account the character belongs to: opaque, shared by every
   * character of one account, so rows with the same value are one player's.
   * Null when the character is linked to no account.
   */
  accountId?: string | null;
  /** The active loadout of each spec the character has one for; empty before enrichment. */
  talentLoadouts?: LeaderboardTalentLoadout[];
}

/** One chosen PvP talent, named in the language asked for. */
export interface LeaderboardPvpTalent {
  slot: number;
  id: number;
  name: string;
  spellId: number | null;
  /** On Blizzard's render server; null until Soulseeker has read the talents. */
  iconUrl: string | null;
}

/** One spec's active loadout, in the entry's own field names. */
export interface LeaderboardTalentLoadout {
  /** Slug, as `spec`: `shadow`. */
  spec: string | null;
  specId: number | null;
  /** The hero talent tree's name and Blizzard id. */
  heroTalents: string | null;
  heroTalentId: number | null;
  /** The in-game import string. */
  talentLoadoutCode: string | null;
  /**
   * The spec's chosen PvP talents, in slot order; empty when none are stored
   * yet. `id` is the PvP talent, which differs by spec for one talent (Smoke
   * Bomb is 1209 for Subtlety, 3480 for Assassination): group by `spellId`.
   */
  pvpTalents: LeaderboardPvpTalent[];
}

export interface LeaderboardResponse {
  /** A region, or `world`: every region together. */
  region: PvpBoard;
  seasonId: number;
  bracket: LeaderboardBracket;
  class: string | null;
  spec: string | null;
  /** `tank`, `healer` or `dps`: only specs of that role. */
  role: Role | null;
  /** `melee` or `ranged`: only damage dealers of that kind. */
  subRole: SubRole | null;
  /** Served from the live ratings (true) or from the season's archive (false). */
  current: boolean;
  /** 1-based. A page past the last one answers with no entries, not an error. */
  page: number;
  pageSize: number;
  /** Rows on the whole board, across every page. */
  total: number;
  totalPages: number;
  /**
   * The board's title cutoff. Null on 2v2 (no title), on a Shuffle or Blitz
   * board covering several specs (each spec has its own: see `inTitleRange`),
   * and for a season with no rewards recorded.
   */
  cutoff: Cutoff | null;
  /**
   * `world` only: each region's cutoff for the board, which `cutoff` cannot be
   * — Blizzard sets them per region. Each entry's `inTitleRange` uses its own.
   */
  regionCutoffs?: Partial<Record<Region, Cutoff | null>>;
  entries: LeaderboardEntry[];
}
