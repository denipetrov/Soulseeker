/**
 * The bodies of Rankwarden's Looking for group endpoints (`POST /lfg/listings`,
 * `PUT /lfg/listings/:id`), and the listing they answer. Validated here before
 * sending, so a payload Rankwarden would refuse with a 400 is caught as the bug
 * it is on this side. Kept identical to Rankwarden's mirror.
 *
 * Rankwarden stores the listing as given, apart from four fields it owns:
 * `_id` (from `id`), `version`, `requesterIds`, and the three top-level times
 * as BSON dates. Everything nested is Soulseeker's and opaque to it.
 */
import { z } from 'zod';

import { LISTING_BRACKETS, LISTING_LANGUAGES, MAX_PENDING } from '../../lfg/lfg.constants.js';

/** Soulseeker's listing and request ids: 9 random bytes, base64url. */
export const LFG_ID = /^[\w-]{12}$/;
/** `accountLinkIdOf`: the account's opaque id, never the Battle.net id. */
const accountId = z.string().regex(/^[\w-]{22}$/);
const isoTime = z.iso.datetime({ offset: true });
const region = z.enum(['us', 'eu', 'kr', 'tw']);
const role = z.enum(['tank', 'healer', 'dps']);
const faction = z.enum(['alliance', 'horde']);

const characterCard = z.object({
  region,
  realmSlug: z.string().min(1),
  realmName: z.string(),
  characterName: z.string().min(1),
  class: z.string().nullable(),
  spec: z.string().nullable(),
  role: role.nullable(),
  level: z.number().int(),
  faction: faction.nullable(),
  race: z.string().nullable(),
  gender: z.enum(['male', 'female']).nullable(),
  itemLevel: z.number().nullable(),
  guild: z.object({ name: z.string(), realmSlug: z.string().nullable() }).nullable(),
  pvpRating: z.number().nullable(),
  mplusScore: z.number().nullable(),
  mplusScoreColor: z.string().nullable(),
  raidProgress: z.object({ raid: z.string(), summary: z.string() }).nullable(),
  fetchedAt: isoTime.nullable(),
});

const joinRequest = z.object({
  id: z.string().regex(LFG_ID),
  accountId,
  battletag: z.string().min(1),
  character: characterCard,
  note: z.string().nullable(),
  requestedAt: isoTime,
  decidedAt: isoTime.nullable(),
});

const slot = z.object({ start: isoTime, end: isoTime });

const base = {
  id: z.string().regex(LFG_ID),
  region,
  createdAt: isoTime,
  updatedAt: isoTime,
  expiresAt: isoTime,
  owner: z.object({ accountId, battletag: z.string().min(1), character: characterCard }),
  language: z.enum(LISTING_LANGUAGES).nullable(),
  faction: faction.nullable(),
  roles: z.array(role),
  specs: z.array(z.object({ class: z.string(), spec: z.string().nullable() })),
  message: z.string(),
  discordUrl: z.string().nullable(),
  capacity: z.number().int().positive(),
  pending: z.array(joinRequest).max(MAX_PENDING),
  approved: z.array(joinRequest),
  rejected: z.array(joinRequest),
};

export const lfgListingSchema = z.discriminatedUnion('type', [
  z.object({
    ...base,
    type: z.literal('pvp'),
    details: z.object({
      bracket: z.enum(LISTING_BRACKETS),
      minRating: z.number().int().nullable(),
    }),
    slots: z.array(slot).min(1),
  }),
  z.object({
    ...base,
    type: z.literal('mplus'),
    details: z.object({
      season: z.string().min(1),
      dungeons: z.array(
        z.object({ slug: z.string(), name: z.string(), keyLevel: z.number().int().nullable() }),
      ),
      minKeyLevel: z.number().int().nullable(),
    }),
    slots: z.array(slot).min(1),
  }),
  z.object({
    ...base,
    type: z.literal('raid'),
    details: z.object({
      raid: z.object({ slug: z.string(), name: z.string() }),
      difficulty: z.enum(['normal', 'heroic', 'mythic']),
      groupSize: z.number().int().positive(),
    }),
    slots: z.array(slot).min(1),
  }),
  z.object({
    ...base,
    type: z.literal('guild'),
    details: z.object({
      guildName: z.string().min(1),
      realmSlug: z.string().min(1),
      days: z.array(z.string()),
      hours: z.object({ start: z.string(), end: z.string() }),
      timeZone: z.string().min(1),
    }),
    slots: z.null(),
  }),
]);
export type LfgListingInput = z.infer<typeof lfgListingSchema>;

/** `POST /lfg/listings`. */
export const createLfgListingSchema = z.object({ listing: lfgListingSchema });
export type CreateLfgListingInput = z.infer<typeof createLfgListingSchema>;

/** `PUT /lfg/listings/:id`: replaces the listing if it is still at `version`. */
export const replaceLfgListingSchema = z.object({
  version: z.number().int().positive(),
  listing: lfgListingSchema,
});
export type ReplaceLfgListingInput = z.infer<typeof replaceLfgListingSchema>;

/** Every write answers the listing as stored, with its new `version`. */
export const storedLfgListingSchema = z.object({
  listing: z.intersection(lfgListingSchema, z.object({ version: z.number().int().positive() })),
});
