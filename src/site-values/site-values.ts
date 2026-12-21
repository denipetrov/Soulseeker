import { REPRESENTATION_MIN_RATINGS } from '@denipetrov/spirit-link/constants';

import {
  BRACKET_CAPACITY,
  GUILD_CAPACITY,
  KEY_LEVEL_LIMITS,
  MAX_DUNGEONS,
  MAX_LISTING_DAYS,
  MAX_LISTINGS_PER_ACCOUNT,
  MAX_REQUESTS_PER_ACCOUNT,
  MAX_SLOT_HOURS,
  MAX_SLOTS,
  MAX_WANTED_SPECS,
  MESSAGE_MAX,
  MPLUS_CAPACITY,
  NOTE_MAX,
  RAID_SIZE_LIMITS,
  RATING_LIMITS,
} from '../lfg/lfg.constants.js';

/**
 * Runs archived per Mythic+ season. Rankwarden's `MPLUS_ARCHIVE_PAGES` (100
 * pages of 20 runs) for each of its five regions: change these with it.
 */
const MPLUS_ARCHIVE = { region: 2_000, world: 10_000 } as const;

/**
 * Values the front end shows or checks forms with, as this service applies
 * them: taken from the constants the validation itself uses, so the two cannot
 * drift apart. Those another answer already carries are not here (a tier
 * list's `minRating`, a board's `pageSize`).
 */
export const SITE_VALUES = {
  lfg: {
    /** Players a PvP group takes besides the poster. */
    bracketCapacity: BRACKET_CAPACITY,
    mplusCapacity: MPLUS_CAPACITY,
    guildCapacity: GUILD_CAPACITY,
    maxListingDays: MAX_LISTING_DAYS,
    maxSlots: MAX_SLOTS,
    maxSlotHours: MAX_SLOT_HOURS,
    messageMax: MESSAGE_MAX,
    noteMax: NOTE_MAX,
    maxListings: MAX_LISTINGS_PER_ACCOUNT,
    maxRequests: MAX_REQUESTS_PER_ACCOUNT,
    maxDungeons: MAX_DUNGEONS,
    maxWantedSpecs: MAX_WANTED_SPECS,
    /** The poster included. */
    raidSize: RAID_SIZE_LIMITS,
    keyLevel: KEY_LEVEL_LIMITS,
    rating: RATING_LIMITS,
  },
  /** The ratings `GET /pvp/spec-representation` takes. */
  representationRatings: [...REPRESENTATION_MIN_RATINGS],
  mplusArchive: MPLUS_ARCHIVE,
};
export type SiteValues = typeof SITE_VALUES;
