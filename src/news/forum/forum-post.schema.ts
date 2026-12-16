import { z } from 'zod';

/**
 * What Soulseeker reads of the forum's `posts/<id>.json` (Discourse). The
 * payload carries some sixty fields, most of them about the reader's own
 * permissions; everything not named here is dropped.
 */
export const forumPostSchema = z.object({
  id: z.number().int(),
  /** The post as HTML, as the forum renders it. */
  cooked: z.string(),
  /** The post as its author wrote it, in Markdown. Absent on some posts. */
  raw: z.string().nullish(),
  created_at: z.string(),
  updated_at: z.string().nullish(),
  name: z.string().nullish(),
  username: z.string(),
  user_title: z.string().nullish(),
  avatar_template: z.string().nullish(),
  topic_id: z.number().int(),
  topic_slug: z.string().nullish(),
  post_number: z.number().int().nullish(),
  post_url: z.string().nullish(),
  reply_count: z.number().int().nullish(),
  deleted_at: z.string().nullish(),
  hidden: z.boolean().nullish(),
});

export type ForumPostPayload = z.infer<typeof forumPostSchema>;
