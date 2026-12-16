import { z } from 'zod';

/**
 * What Soulseeker reads of the forum's `site.json` (Discourse): its
 * categories, ~210 on the US World of Warcraft forums, in a ~450 KB document
 * that carries the site's whole settings besides. Colours are hex without the
 * `#`; a subcategory names its parent.
 */
export const forumSiteSchema = z.looseObject({
  categories: z.array(
    z.looseObject({
      id: z.number().int(),
      name: z.string(),
      slug: z.string(),
      color: z.string().nullish(),
      text_color: z.string().nullish(),
      position: z.number().int().nullish(),
      parent_category_id: z.number().int().nullish(),
    }),
  ),
});

export type ForumSitePayload = z.infer<typeof forumSiteSchema>;
