import { z } from 'zod';

import {
  favoriteCharactersSchema,
  favoriteGuildsSchema,
} from '../../../characters/dto/favorite-keys.js';
import { RAIDERIO_REGIONS } from '../../../raiderio/raiderio.constants.js';

/**
 * `POST /pve/favorites` with
 * `{ "characters": [{ "region": "us", "realmSlug": "area-52", "characterName": "Skollcat" }], "guilds": [1047044] }`.
 * Both lists optional.
 */
export const pveFavoritesBodySchema = z.object({
  characters: favoriteCharactersSchema(RAIDERIO_REGIONS),
  guilds: favoriteGuildsSchema,
});

export type PveFavoritesBody = z.infer<typeof pveFavoritesBodySchema>;
