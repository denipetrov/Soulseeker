import { z } from 'zod';

import { characterNameSchema, realmSlugSchema } from './character-identity.js';
import { mplusCharacterKey } from '../entities/mplus-character.entity.js';

/** Characters, or guilds, in one favorites request. */
export const MAX_FAVORITES = 50;

/** One character of a favorites list, as it was asked for. */
export interface FavoriteCharacterKey {
  /** `region/realmSlug/name`, the name NFC-normalised and lowercased: `us/area-52/skollcat`. */
  key: string;
  region: string;
  realmSlug: string;
  characterName: string;
}

/**
 * `characters: [{ region, realmSlug, characterName }]`: characters by the
 * identity both game modes share. Any case; the answer gives each back as
 * `key`, lowercased. Duplicates count once.
 */
export function favoriteCharactersSchema<const R extends readonly [string, ...string[]]>(
  regions: R,
) {
  const character = z.object({
    region: z
      .string()
      .trim()
      .toLowerCase()
      .pipe(z.enum(regions))
      .meta({ description: 'Region.', enum: [...regions], example: 'eu' }),
    realmSlug: realmSlugSchema,
    characterName: characterNameSchema,
  });

  return z
    .array(character)
    .max(MAX_FAVORITES, `lists more than ${MAX_FAVORITES} characters`)
    .default([])
    .transform((list): FavoriteCharacterKey[] => {
      const keys = new Map<string, FavoriteCharacterKey>();
      for (const { region, realmSlug, characterName } of list) {
        const key = mplusCharacterKey(region, realmSlug, characterName);
        if (!keys.has(key)) keys.set(key, { key, region, realmSlug, characterName });
      }
      return [...keys.values()];
    })
    .meta({
      description: `Characters, at most ${MAX_FAVORITES}, each by region, realm slug and name.`,
      example: [{ region: 'eu', realmSlug: 'kazzak', characterName: 'Lesauceboss' }],
    });
}

/** `guilds: [1047044, 316123]`: Raider.io guild ids. Duplicates count once. */
export const favoriteGuildsSchema = z
  .array(z.number().int().positive())
  .max(MAX_FAVORITES, `lists more than ${MAX_FAVORITES} guilds`)
  .default([])
  .transform((ids) => [...new Set(ids)])
  .meta({
    description:
      `Raider.io guild ids, at most ${MAX_FAVORITES}: the \`id\` of a guild search ` +
      'suggestion, or `guildId` on the guild page.',
    example: [1047044, 316123],
  });
