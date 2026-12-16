import { z } from 'zod';

/**
 * `profile/user/wow`: the logged-in user's WoW accounts and their characters
 * in one region, read with the user's own token. Every character field is
 * lenient: one odd entry must not cost the whole list.
 */
const named = z.object({ name: z.string().nullish() }).passthrough();
const typed = z.object({ type: z.string().nullish() }).passthrough();

export const accountCharacterSchema = z.object({
  id: z.number().int().positive(),
  name: z.string().min(1),
  level: z.number().int().nullish(),
  realm: z.object({ slug: z.string().min(1), name: z.string().nullish() }).passthrough(),
  playable_class: z.object({ id: z.number().int() }).passthrough().nullish(),
  playable_race: named.nullish(),
  gender: typed.nullish(),
  faction: typed.nullish(),
});

export const accountProfileSchema = z.object({
  wow_accounts: z
    .array(
      z.object({
        id: z.number().int().optional(),
        characters: z.array(z.unknown()).default([]),
      }),
    )
    .default([]),
});

export type AccountProfilePayload = z.infer<typeof accountProfileSchema>;
export type AccountCharacterPayload = z.infer<typeof accountCharacterSchema>;
