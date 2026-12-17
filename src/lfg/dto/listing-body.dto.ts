import { z } from 'zod';
import { RaidDifficulty } from '@denipetrov/spirit-link/constants';

import { characterNameSchema, realmSlugSchema } from '../../characters/dto/character-identity.js';
import { isClass, isSpecOf } from '../../pvp/specs.js';
import {
  DEFAULT_PAGE_SIZE,
  LISTING_BRACKETS,
  LISTING_LANGUAGES,
  LISTING_TYPES,
  MAX_DUNGEONS,
  MAX_LISTING_DAYS,
  MAX_LISTING_MS,
  MAX_PAGE_SIZE,
  MAX_SLOT_MS,
  MAX_SLOTS,
  MAX_WANTED_SPECS,
  MESSAGE_MAX,
  NOTE_MAX,
  WEEKDAYS,
} from '../lfg.constants.js';
import type { Role } from '../lfg.types.js';
import { discordInviteSchema, plainTextSchema } from '../plain-text.js';
import { fillsAnyRole } from '../wanted.js';

export const LISTING_REGIONS = ['us', 'eu', 'kr', 'tw'] as const;
const ROLES = ['tank', 'healer', 'dps'] as const;
const FACTIONS = ['alliance', 'horde'] as const;
const DIFFICULTIES = Object.values(RaidDifficulty) as [string, ...string[]];

/** Lowercased, then one of `values`; the docs keep the enum (see `ApiZodQuery`). */
const lower = <const T extends readonly [string, ...string[]]>(values: T) =>
  z
    .string()
    .trim()
    .toLowerCase()
    .pipe(z.enum(values))
    .meta({ enum: [...values] });

const slug = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'must be a slug')
  .max(80);

/** One of the caller's own characters: checked against their account's list. */
export const ownCharacterSchema = z.object({
  region: lower(LISTING_REGIONS),
  realmSlug: realmSlugSchema,
  characterName: characterNameSchema,
});
export type OwnCharacter = z.infer<typeof ownCharacterSchema>;

const rolesSchema = z
  .array(lower(ROLES))
  .max(3)
  .default([])
  .transform((roles) => [...new Set(roles)])
  .meta({ description: 'Roles wanted; empty or absent: any.', example: ['healer'] });

const specsSchema = z
  .array(
    z
      .object({
        class: z.string().trim().toLowerCase(),
        spec: z.string().trim().toLowerCase().nullish(),
      })
      .superRefine((wanted, ctx) => {
        if (!isClass(wanted.class)) {
          ctx.addIssue({ code: 'custom', path: ['class'], message: 'is not a known class' });
        } else if (wanted.spec && !isSpecOf(wanted.class, wanted.spec)) {
          ctx.addIssue({
            code: 'custom',
            path: ['spec'],
            message: `is not a ${wanted.class} spec`,
          });
        }
      })
      .transform((wanted) => ({ class: wanted.class, spec: wanted.spec ?? null })),
  )
  .max(MAX_WANTED_SPECS)
  .default([])
  .transform((list) => {
    const seen = new Map(list.map((wanted) => [`${wanted.class}/${wanted.spec ?? ''}`, wanted]));
    return [...seen.values()];
  })
  .meta({
    description:
      'Classes, or specs of a class, wanted; empty or absent: any. `spec` null: any spec.',
    example: [
      { class: 'priest', spec: 'discipline' },
      { class: 'evoker', spec: null },
    ],
  });

const isoInstant = z.iso
  .datetime({ offset: true })
  .transform((value) => new Date(value).toISOString());

/** What `isoInstant` answers: `toISOString`. */
const NORMALISED_INSTANT = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/;

/** When the poster can play: windows of at most a day, ending within 30 days. */
const slotsSchema = z
  .array(z.object({ start: isoInstant, end: isoInstant }))
  .min(1, 'needs at least one window')
  .max(MAX_SLOTS)
  .superRefine((slots, ctx) => {
    const now = Date.now();
    slots.forEach((slot, index) => {
      // An entry that is no instant has its issue already.
      if (!NORMALISED_INSTANT.test(slot.start) || !NORMALISED_INSTANT.test(slot.end)) return;
      const start = Date.parse(slot.start);
      const end = Date.parse(slot.end);
      const issue = (message: string) => ctx.addIssue({ code: 'custom', path: [index], message });
      if (end <= start) issue('must end after it starts');
      else if (end - start > MAX_SLOT_MS) issue('must be at most 24 hours long');
      else if (end <= now) issue('must end in the future');
      else if (end > now + MAX_LISTING_MS) issue(`must end within ${MAX_LISTING_DAYS} days`);
    });
  })
  .transform((slots) => [...slots].sort((a, b) => a.start.localeCompare(b.start)))
  .meta({
    description: `Availability windows, ISO 8601 (UTC answered), each at most 24 h, ending within ${MAX_LISTING_DAYS} days. The listing ends with the last.`,
    example: [{ start: '2026-12-18T18:00:00Z', end: '2026-12-18T22:00:00Z' }],
  });

const common = {
  character: ownCharacterSchema,
  language: lower(LISTING_LANGUAGES)
    .nullish()
    .transform((value) => value ?? null),
  faction: lower(FACTIONS)
    .nullish()
    .transform((value) => value ?? null),
  roles: rolesSchema,
  specs: specsSchema,
  message: plainTextSchema(MESSAGE_MAX),
  discordUrl: discordInviteSchema.nullish().transform((value) => value ?? null),
};

const pvpListing = z.object({
  type: z.literal('pvp'),
  ...common,
  bracket: lower(LISTING_BRACKETS),
  minRating: z
    .number()
    .int()
    .min(0)
    .max(5000)
    .nullish()
    .transform((v) => v ?? null),
  slots: slotsSchema,
});

const mplusListing = z.object({
  type: z.literal('mplus'),
  ...common,
  /** Empty or absent: any dungeon. */
  dungeons: z
    .array(
      z.object({
        dungeon: slug,
        keyLevel: z
          .number()
          .int()
          .min(2)
          .max(40)
          .nullish()
          .transform((v) => v ?? null),
      }),
    )
    .max(MAX_DUNGEONS)
    .default([]),
  minKeyLevel: z
    .number()
    .int()
    .min(2)
    .max(40)
    .nullish()
    .transform((v) => v ?? null),
  slots: slotsSchema,
});

const raidListing = z
  .object({
    type: z.literal('raid'),
    ...common,
    raid: slug,
    difficulty: lower(DIFFICULTIES),
    groupSize: z.number().int().min(2).max(30),
  })
  .extend({ slots: slotsSchema })
  .superRefine((listing, ctx) => {
    if (listing.difficulty === 'mythic' && listing.groupSize > 20) {
      ctx.addIssue({ code: 'custom', path: ['groupSize'], message: 'is at most 20 on mythic' });
    }
  });

const clock = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/, 'must be a time, HH:MM');

const guildListing = z
  .object({
    type: z.literal('guild'),
    ...common,
    guildName: z
      .string()
      .trim()
      .regex(/^[\p{L}' -]{2,24}$/u, 'must be a guild name: letters, spaces, apostrophes, hyphens'),
    guildRealmSlug: realmSlugSchema,
    days: z
      .array(lower(WEEKDAYS))
      .min(1)
      .max(7)
      .transform((days) => WEEKDAYS.filter((day) => days.includes(day))),
    hours: z.object({ start: clock, end: clock }),
    timeZone: z.string().refine((zone) => {
      try {
        new Intl.DateTimeFormat('en', { timeZone: zone });
        return true;
      } catch {
        return false;
      }
    }, 'must be an IANA time zone, e.g. "Europe/Berlin"'),
    endsAt: isoInstant,
  })
  .superRefine((listing, ctx) => {
    const end = Date.parse(listing.endsAt);
    if (NORMALISED_INSTANT.test(listing.endsAt)) {
      if (end <= Date.now())
        ctx.addIssue({ code: 'custom', path: ['endsAt'], message: 'must be in the future' });
      if (end > Date.now() + MAX_LISTING_MS) {
        ctx.addIssue({
          code: 'custom',
          path: ['endsAt'],
          message: `must be within ${MAX_LISTING_DAYS} days`,
        });
      }
    }
    if (listing.hours.start === listing.hours.end) {
      ctx.addIssue({
        code: 'custom',
        path: ['hours'],
        message: 'must end at another time than it starts',
      });
    }
  });

/**
 * `POST /lfg/listings`: one of four kinds, by `type`. Every kind names one of
 * the caller's own characters as the poster; the BattleTag comes from the
 * login.
 */
export const createListingSchema = z
  .discriminatedUnion('type', [pvpListing, mplusListing, raidListing, guildListing])
  .superRefine((listing, ctx) => {
    // Every class or spec asked for must be able to fill a role asked for.
    listing.specs.forEach((entry, index) => {
      if (!fillsAnyRole(entry, listing.roles as Role[])) {
        ctx.addIssue({
          code: 'custom',
          path: ['specs', index],
          message: `cannot fill ${listing.roles.join(' or ')}`,
        });
      }
    });
  });
export type CreateListingBody = z.infer<typeof createListingSchema>;

/** `POST /lfg/listings/:id/requests`: which of the caller's characters asks, and a note. */
export const joinRequestSchema = z.object({
  character: ownCharacterSchema,
  note: plainTextSchema(NOTE_MAX, 0)
    .nullish()
    .transform((note) => note || null),
});
export type JoinRequestBody = z.infer<typeof joinRequestSchema>;

/** A listing's or request's id in the path. */
export const idSchema = z.string().regex(/^[A-Za-z0-9_-]{12}$/, 'is not a listing id');

/**
 * `GET /lfg/listings?type=mplus&region=eu&role=healer&page=1`: every filter
 * optional. A type-specific filter (`bracket`, `dungeon`, `raid`,
 * `difficulty`) keeps to listings of its type.
 */
export const browseQuerySchema = z
  .object({
    type: lower(LISTING_TYPES).optional(),
    region: lower(LISTING_REGIONS).optional(),
    language: lower(LISTING_LANGUAGES).optional(),
    faction: lower(FACTIONS).optional(),
    role: lower(ROLES).optional().meta({ description: 'Listings wanting this role, or any.' }),
    class: z.string().trim().toLowerCase().optional(),
    spec: z.string().trim().toLowerCase().optional(),
    bracket: lower(LISTING_BRACKETS).optional().meta({ description: 'PvP only.' }),
    dungeon: slug
      .optional()
      .meta({ description: 'Mythic+ only: listings naming it, or any dungeon.' }),
    raid: slug.optional().meta({ description: 'Raid only.' }),
    difficulty: lower(DIFFICULTIES).optional().meta({ description: 'Raid only.' }),
    page: z.coerce.number().int().min(1).max(1000).default(1),
    pageSize: z.coerce.number().int().min(1).max(MAX_PAGE_SIZE).default(DEFAULT_PAGE_SIZE),
  })
  .superRefine((query, ctx) => {
    const typed = (field: 'bracket' | 'dungeon' | 'raid' | 'difficulty', type: string) => {
      if (query[field] && query.type && query.type !== type) {
        ctx.addIssue({ code: 'custom', path: [field], message: `is for type ${type} only` });
      }
    };
    typed('bracket', 'pvp');
    typed('dungeon', 'mplus');
    typed('raid', 'raid');
    typed('difficulty', 'raid');
    if (query.spec && !query.class) {
      ctx.addIssue({ code: 'custom', path: ['spec'], message: 'needs class' });
    } else if (query.class && !isClass(query.class)) {
      ctx.addIssue({ code: 'custom', path: ['class'], message: 'is not a known class' });
    } else if (query.class && query.spec && !isSpecOf(query.class, query.spec)) {
      ctx.addIssue({ code: 'custom', path: ['spec'], message: `is not a ${query.class} spec` });
    }
  });
export type BrowseQuery = z.infer<typeof browseQuerySchema>;
