import { z } from 'zod';

import { RAIDERIO_REGIONS } from '../../../raiderio/raiderio.constants.js';
import {
  DEFAULT_PAGE_SIZE,
  MAX_OFFSET,
  MAX_PAGE_SIZE,
} from '../../../pvp/leaderboard/dto/leaderboard-query.dto.js';
import { checkRoleFilters, ROLES, subRoleSchema } from '../../../pvp/roles.js';
import { classSchema } from '../../../pvp/class.schema.js';
import { specsOf } from '../../../pvp/specs.js';
import { slugSchema, WORLD } from '../../bosses/dto/bosses-query.dto.js';
import { CURRENT_SEASON } from '../../shared/mplus-season.resolver.js';

/** Every region together. */
export const MPLUS_BOARDS = [WORLD, ...RAIDERIO_REGIONS] as const;
/** spirit-link's `SpecRole`: `tank`, `healer`, `dps`. */
export const MPLUS_ROLES = ROLES;

const slugOf = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z]+$/, 'must be a slug of letters, e.g. "beastmastery"');

/**
 * `GET /pve/mplus-leaderboard?region=eu&season=current&class=mage&spec=arcane&page=1&pageSize=50`
 *
 * Every parameter is optional. `spec` needs `class`; `role` takes `class` or
 * not, but never comes with `spec` — a spec has one role already.
 */
export const mplusLeaderboardQuerySchema = z
  .object({
    region: z
      .string()
      .trim()
      .toLowerCase()
      .pipe(z.enum(MPLUS_BOARDS))
      .default(WORLD)
      .meta({
        description: '`world` (the default), or one region.',
        enum: [...MPLUS_BOARDS],
        example: 'eu',
      }),
    season: slugSchema.default(CURRENT_SEASON).meta({
      description:
        'A Mythic+ season slug, e.g. `season-mn-1`, or `current` (the default). A past ' +
        'season is read from the archive.',
      example: 'season-mn-2',
    }),
    class: classSchema('Class slug.'),
    spec: slugOf
      .optional()
      .meta({ description: 'Spec slug of `class`, e.g. `arcane`. Needs class; not with role.' }),
    role: z
      .string()
      .trim()
      .toLowerCase()
      .pipe(z.enum(MPLUS_ROLES))
      .optional()
      .meta({
        description: 'With or without class; not with spec.',
        enum: [...MPLUS_ROLES],
      }),
    subRole: subRoleSchema,
    page: z.coerce.number().int().positive().default(1).meta({ description: '1-based page.' }),
    pageSize: z.coerce
      .number()
      .int()
      .positive()
      .max(MAX_PAGE_SIZE)
      .default(DEFAULT_PAGE_SIZE)
      .meta({ description: `Characters per page, at most ${MAX_PAGE_SIZE}.` }),
  })
  .superRefine((query, ctx) => {
    if (query.spec && !query.class) {
      ctx.addIssue({ code: 'custom', path: ['spec'], message: 'needs class' });
    }
    checkRoleFilters(query, ctx);
    if (query.spec && query.class && !specsOf(query.class).includes(query.spec)) {
      ctx.addIssue({ code: 'custom', path: ['spec'], message: `is not a ${query.class} spec` });
    }
    if ((query.page - 1) * query.pageSize > MAX_OFFSET) {
      ctx.addIssue({ code: 'custom', path: ['page'], message: `is past row ${MAX_OFFSET}` });
    }
  })
  .transform((query) => ({
    ...query,
    class: query.class ?? null,
    spec: query.spec ?? null,
    role: query.role ?? null,
    subRole: query.subRole ?? null,
  }));

export type MplusLeaderboardQuery = z.infer<typeof mplusLeaderboardQuerySchema>;
