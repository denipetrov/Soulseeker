import { z } from 'zod';

import { REGIONS } from '../../../blizzard/blizzard.constants.js';
import { favoriteCharactersSchema } from '../../../characters/dto/favorite-keys.js';

/**
 * `POST /pvp/favorites` with
 * `{ "characters": [{ "region": "eu", "realmSlug": "kazzak", "characterName": "Lesauceboss" }] }`.
 * A body, not a query: 50 characters with long realms or CJK names do not fit
 * a URL comfortably.
 */
export const pvpFavoritesBodySchema = z.object({
  characters: favoriteCharactersSchema(REGIONS),
});

export type PvpFavoritesBody = z.infer<typeof pvpFavoritesBodySchema>;
