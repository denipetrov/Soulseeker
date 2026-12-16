import { z } from 'zod';

import { CURRENT_SEASON, includeSeasonsSchema } from '../../../seasons/season-rewards.js';
import { slugSchema } from '../../bosses/dto/bosses-query.dto.js';

/**
 * `GET /pve/season-rewards?season=season-mn-2&includeSeasons=true&raid=current&includeRaids=true`
 *
 * All optional: by default, the newest season's rewards alone. `season` is
 * null for `current`; `raid` is undefined when not asked for (no raid) and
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
  raid: slugSchema
    .optional()
    .transform((value) => (value === CURRENT_SEASON ? null : value))
    .meta({
      description:
        'A raid slug, as `GET /pve/raids` lists them, or `current`: the raid in progress (the ' +
        'newest raid with rewards if that one awards nothing). Adds `raid`, what it awards. ' +
        'Without it, `raid` is null.',
      example: 'the-venomous-abyss',
    }),
  includeRaids: z
    .enum(['true', 'false'])
    .default('false')
    .transform((value) => value === 'true')
    .meta({
      description:
        '`true` adds `raids`, every raid with rewards, newest first, for a raid picker. ' +
        'Defaults to `false` (`raids` is null).',
      example: 'true',
    }),
});

export type MplusSeasonRewardsQuery = z.infer<typeof mplusSeasonRewardsQuerySchema>;
