import { z } from 'zod';

import { requiredNumber } from '../../common/pipes/required-number.js';

export const DEFAULT_FORUM_PAGE_SIZE = 20;
export const MAX_FORUM_PAGE_SIZE = 100;

/** `GET /news/forum-posts?page=1&pageSize=20[&categoryId=171]`. Every parameter is optional. */
export const forumPostsQuerySchema = z
  .object({
    page: z.coerce.number().int().positive().default(1).meta({ description: '1-based page.' }),
    pageSize: z.coerce
      .number()
      .int()
      .positive()
      .max(MAX_FORUM_PAGE_SIZE)
      .default(DEFAULT_FORUM_PAGE_SIZE)
      .meta({ description: `Posts per page, at most ${MAX_FORUM_PAGE_SIZE}.` }),
    categoryId: z.coerce
      .number()
      .int()
      .positive()
      .optional()
      .meta({
        description:
          'One forum category (sub-forum) only, by its forum id, as `categoryId` on each ' +
          'post (e.g. 171, General Discussion). Every category without it.',
        example: 171,
      }),
  })
  .transform((query) => ({ ...query, categoryId: query.categoryId ?? null }));

export type ForumPostsQuery = z.infer<typeof forumPostsQuerySchema>;

/** `GET /news/forum-post?id=31190437` */
export const forumPostQuerySchema = z.object({
  id: requiredNumber(z.coerce.number().int().positive()).meta({
    description: 'The post, as `id` on `/news/forum-posts`.',
    example: 31190437,
  }),
});

export type ForumPostQuery = z.infer<typeof forumPostQuerySchema>;
