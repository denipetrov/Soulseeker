import { z } from 'zod';

import { CURRENT_SEASON, includeSeasonsSchema } from '../../../seasons/season-rewards.js';
import { slugSchema } from '../../bosses/dto/bosses-query.dto.js';

/**
 * `GET /pve/season-rewards?season=season-mn-2&includeSeasons=true`
 *
 * Both optional: by default, the newest season's rewards alone. `season` is
 * null for `current`.
 */
export const mplusSeasonRewardsQuerySchema = z.object({
  season: slugSchema
    .default(CURRENT_SEASON)
    .transform((value) => (value === CURRENT_SEASON ? null : value))
    .meta({
      description:
        'A Mythic+ season slug, as `GET /pve/mplus-seasons` lists them, or `current` (the ' +
        'default): the newest season with rewards.',
      example: 'season-mn-2',
    }),
  includeSeasons: includeSeasonsSchema,
});

export type MplusSeasonRewardsQuery = z.infer<typeof mplusSeasonRewardsQuerySchema>;
