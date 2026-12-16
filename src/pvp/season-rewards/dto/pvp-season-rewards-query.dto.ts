import { z } from 'zod';

import { CURRENT_SEASON, includeSeasonsSchema } from '../../../seasons/season-rewards.js';

/**
 * `GET /pvp/season-rewards?season=42&includeSeasons=true`
 *
 * Both optional: by default, the newest season's rewards alone. `season` is
 * null for `current`.
 */
export const pvpSeasonRewardsQuerySchema = z.object({
  season: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^(?:current|[1-9]\d{0,3})$/, 'must be a PvP season id, e.g. 42, or "current"')
    .default(CURRENT_SEASON)
    .transform((value) => (value === CURRENT_SEASON ? null : Number(value)))
    .meta({
      description:
        'Blizzard’s PvP season id (1 = The Burning Crusade Season 1), or `current` (the ' +
        'default): the newest season with rewards.',
      example: '42',
    }),
  includeSeasons: includeSeasonsSchema,
});

export type PvpSeasonRewardsQuery = z.infer<typeof pvpSeasonRewardsQuerySchema>;
