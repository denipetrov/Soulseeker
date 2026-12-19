/** What a listing is for. */
export const LISTING_TYPES = ['pvp', 'mplus', 'raid', 'guild'] as const;
export type ListingType = (typeof LISTING_TYPES)[number];

/**
 * The PvP brackets a group queues for. Solo Shuffle and Blitz queue alone, so
 * there is no group to list.
 */
export const LISTING_BRACKETS = ['2v2', '3v3', 'rbg'] as const;
export type ListingBracket = (typeof LISTING_BRACKETS)[number];

/** Players a PvP bracket's group holds besides the poster. */
export const BRACKET_CAPACITY: Record<ListingBracket, number> = { '2v2': 1, '3v3': 2, rbg: 9 };

/** What a listing may ask for. Keys and ratings are bounds on input, not the game's own. */
export const RATING_LIMITS = { min: 0, max: 5000 } as const;
export const KEY_LEVEL_LIMITS = { min: 2, max: 40 } as const;
/** Raid group size, the poster included. */
export const RAID_SIZE_LIMITS = { min: 2, max: 30, mythicMax: 20 } as const;

/** A Mythic+ group: the poster and four more. */
export const MPLUS_CAPACITY = 4;

/** Members a guild post takes in before it is full. */
export const GUILD_CAPACITY = 50;

/** The languages a listing can name, as two-letter codes of the game's languages. */
export const LISTING_LANGUAGES = ['en', 'de', 'fr', 'es', 'it', 'pt', 'ru', 'ko', 'zh'] as const;

export const WEEKDAYS = [
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
  'sunday',
] as const;

/** How far ahead a listing may run. */
export const MAX_LISTING_DAYS = 30;
export const MAX_LISTING_MS = MAX_LISTING_DAYS * 86_400_000;

/** Availability windows on one listing, and the longest one. */
export const MAX_SLOTS = 20;
export const MAX_SLOT_HOURS = 24;
export const MAX_SLOT_MS = MAX_SLOT_HOURS * 3_600_000;

/** A listing's message, and a join request's note, in characters. */
export const MESSAGE_MAX = 500;
export const NOTE_MAX = 200;

/** Listings one account may have open at once. */
export const MAX_LISTINGS_PER_ACCOUNT = 5;
/** Join requests one account may have open (pending or approved) at once. */
export const MAX_REQUESTS_PER_ACCOUNT = 20;
/** Pending requests one listing holds. */
export const MAX_PENDING = 50;

/** Classes and specs a listing may ask for. */
export const MAX_WANTED_SPECS = 40;
/** Dungeons a Mythic+ listing may name. */
export const MAX_DUNGEONS = 12;

/** Browse page size. */
export const DEFAULT_PAGE_SIZE = 20;
export const MAX_PAGE_SIZE = 50;
/** The newest listings of one type a browse looks through, at most. */
export const BROWSE_SCAN = 1_000;
