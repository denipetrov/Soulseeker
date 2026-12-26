import type { ListingBracket, ListingType } from './lfg.constants.js';

export type Role = 'tank' | 'healer' | 'dps';
export type ListingFaction = 'alliance' | 'horde';
export type Difficulty = 'normal' | 'heroic' | 'mythic';
export type ListingRegion = 'us' | 'eu' | 'kr' | 'tw';

/**
 * A character on a listing, in short: who it is from the account's character
 * list, and what it brings, read from Blizzard and Raider.io when it was put
 * on the listing (the poster on create, a player on asking to join, again on
 * approval). Every read field is null when its source had nothing or failed:
 * a character missing from Rankwarden still shows.
 */
export interface CharacterCard {
  region: ListingRegion;
  realmSlug: string;
  realmName: string;
  characterName: string;
  /** The class slug every other route uses; null for a class this service does not know. */
  class: string | null;
  /** The active spec's slug (`discipline`), from Blizzard's profile. */
  spec: string | null;
  /** The active spec's role. */
  role: Role | null;
  level: number;
  faction: ListingFaction | null;
  race: string | null;
  /** From Blizzard's profile, else the account's list; null on cards stored before it was kept. */
  gender: 'male' | 'female' | null;
  /** Equipped item level. */
  itemLevel: number | null;
  guild: { name: string; realmSlug: string | null } | null;
  /** PvP listings: the character's rating this season in the listing's bracket. */
  pvpRating: number | null;
  /** Mythic+ and guild listings: the current season's Raider.io score. */
  mplusScore: number | null;
  /** The score's colour on Raider.io, `#ff8000`. */
  mplusScoreColor: string | null;
  /**
   * Raid listings: the progress on the listing's raid; guild listings: on the
   * current raid. Raider.io's summary, `6/8 H`.
   */
  raidProgress: { raid: string; summary: string } | null;
  /** When the fields above were read; null when neither source answered. */
  fetchedAt: string | null;
}

/** A class, or one spec of it, a listing is looking for. */
export interface WantedSpec {
  class: string;
  /** Null: any spec of the class. */
  spec: string | null;
}

/** A window the poster is available in, ISO 8601 UTC. */
export interface Slot {
  start: string;
  end: string;
}

export interface PvpDetails {
  bracket: ListingBracket;
  minRating: number | null;
}

export interface MplusDetails {
  /** The live season of the listing's region when it was posted. */
  season: string;
  /** Empty: any dungeon. */
  dungeons: { slug: string; name: string; keyLevel: number | null }[];
  minKeyLevel: number | null;
}

export interface RaidDetails {
  raid: { slug: string; name: string };
  difficulty: Difficulty;
  /** Players in the group being formed, the poster included. */
  groupSize: number;
}

export interface GuildDetails {
  guildName: string;
  realmSlug: string;
  days: string[];
  /** `18:30` to `22:00` in `timeZone`; an end before the start runs past midnight. */
  hours: { start: string; end: string };
  timeZone: string;
}

export type ListingDetails = PvpDetails | MplusDetails | RaidDetails | GuildDetails;

/**
 * A request to join, as stored. `accountId` is the account's opaque id
 * (`accountLinkIdOf`), never the Battle.net id; it never leaves Soulseeker's
 * answers either.
 */
export interface StoredRequest {
  id: string;
  accountId: string;
  battletag: string;
  character: CharacterCard;
  note: string | null;
  requestedAt: string;
  /** When the owner approved or rejected it, or the player was removed. */
  decidedAt: string | null;
}

interface StoredListingBase {
  id: string;
  /** Rankwarden's: 1 when posted, one more on every change. A change names the version it read. */
  version: number;
  region: ListingRegion;
  createdAt: string;
  updatedAt: string;
  /** When the listing ends, and Mongo's TTL index removes it. */
  expiresAt: string;
  owner: { accountId: string; battletag: string; character: CharacterCard };
  language: string | null;
  faction: ListingFaction | null;
  /** Empty: any role. */
  roles: Role[];
  /** Empty: any class. */
  specs: WantedSpec[];
  message: string;
  discordUrl: string | null;
  /** Approved players the listing takes, the poster aside. */
  capacity: number;
  pending: StoredRequest[];
  approved: StoredRequest[];
  /** Rejected or removed: kept so the player sees the outcome and cannot ask again. */
  rejected: StoredRequest[];
}

export type StoredListing =
  | (StoredListingBase & { type: 'pvp'; details: PvpDetails; slots: Slot[] })
  | (StoredListingBase & { type: 'mplus'; details: MplusDetails; slots: Slot[] })
  | (StoredListingBase & { type: 'raid'; details: RaidDetails; slots: Slot[] })
  | (StoredListingBase & { type: 'guild'; details: GuildDetails; slots: null });

export interface RequestView {
  id: string;
  character: CharacterCard;
  /** Shown to the owner, and to approved players for one another; null otherwise. */
  battletag: string | null;
  note: string | null;
  requestedAt: string;
  decidedAt: string | null;
}

export type RequestStatus = 'pending' | 'approved' | 'rejected';

export interface ListingView {
  id: string;
  type: ListingType;
  region: ListingRegion;
  createdAt: string;
  updatedAt: string;
  expiresAt: string;
  owner: { battletag: string; character: CharacterCard };
  language: string | null;
  faction: ListingFaction | null;
  roles: Role[];
  specs: WantedSpec[];
  message: string;
  discordUrl: string | null;
  details: ListingDetails;
  /** Null on guild posts, which have a weekly schedule in `details`. */
  slots: Slot[] | null;
  capacity: number;
  /** `approved.length === capacity`: no more requests are taken. */
  full: boolean;
  approved: RequestView[];
  pendingCount: number;
  /** Only for the owner; null for everyone else. */
  pending: RequestView[] | null;
  /** What this listing is to the caller. */
  viewer: {
    isOwner: boolean;
    request: { id: string; status: RequestStatus; requestedAt: string } | null;
  };
}

export interface ListingsPage {
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
  listings: ListingView[];
}

/** `DELETE /admin/lfg/listings/:id`: what was removed, for the moderator's record. */
export interface ModeratedListing {
  id: string;
  type: ListingType;
  region: ListingRegion;
  createdAt: string;
  owner: { battletag: string; character: CharacterCard };
  message: string;
  discordUrl: string | null;
  removedAt: string;
}

export interface MyListingsResponse {
  listings: ListingView[];
  /** Listings the caller asked to join, with where each request stands. */
  requests: ListingView[];
}
