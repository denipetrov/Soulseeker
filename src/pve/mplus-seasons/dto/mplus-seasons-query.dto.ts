import { z } from 'zod';

import { slugSchema } from '../../bosses/dto/bosses-query.dto.js';

/** `GET /pve/mplus-seasons?details=none` */
export const mplusSeasonsQuerySchema = z.object({
  details: z
    .enum(['all', 'none'])
    .default('all')
    .meta({
      description:
        '`none` leaves each season’s `cutoffs` and `scoreColors` out. Defaults to `all`.',
      enum: ['all', 'none'],
      example: 'none',
    }),
});
export type MplusSeasonsQuery = z.infer<typeof mplusSeasonsQuerySchema>;

/** `:season` in `GET /pve/mplus-seasons/:season`. */
export const mplusSeasonSlugSchema = slugSchema;
