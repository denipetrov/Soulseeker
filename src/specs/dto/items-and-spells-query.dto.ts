import { z } from 'zod';

import { playableQuerySchema } from './locale-query.dto.js';

/** Ids one request may ask for, items and spells together: a page's worth. */
export const MAX_LOOKUP_IDS = 60;

const ids = (what: string, example: string) =>
  z
    .string()
    .default('')
    .transform((value, ctx): number[] => {
      const parts = value
        .split(',')
        .map((part) => part.trim())
        .filter(Boolean);
      if (parts.some((part) => !/^[1-9]\d{0,8}$/.test(part))) {
        ctx.addIssue({ code: 'custom', message: 'must be ids separated by commas' });
        return z.NEVER;
      }

      return [...new Set(parts.map(Number))];
    })
    .meta({ description: `${what} ids, separated by commas.`, example });

/** `GET /items-and-spells?items=237834,251513&spells=356520&locale=de_DE` */
export const itemsAndSpellsQuerySchema = playableQuerySchema
  .extend({
    items: ids('Item', '237834,251513'),
    spells: ids('Spell', '356520'),
  })
  .superRefine(({ items, spells }, ctx) => {
    const asked = items.length + spells.length;
    if (asked === 0) {
      ctx.addIssue({ code: 'custom', path: ['items'], message: 'needs items or spells' });
    } else if (asked > MAX_LOOKUP_IDS) {
      ctx.addIssue({
        code: 'custom',
        path: ['items'],
        message: `and spells take at most ${MAX_LOOKUP_IDS} ids together`,
      });
    }
  });
export type ItemsAndSpellsQuery = z.infer<typeof itemsAndSpellsQuerySchema>;
