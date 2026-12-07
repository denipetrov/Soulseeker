import { z } from 'zod';

/** `POST id.twitch.tv/oauth2/token`, client credentials grant. */
export const twitchTokenSchema = z.object({
  access_token: z.string().min(1),
  /** Seconds; app tokens live about two months. */
  expires_in: z.number().int().positive(),
});

/** One entry of Helix `GET /streams`. Only live streams are ever listed. */
export const twitchStreamSchema = z.object({
  id: z.string(),
  user_id: z.string(),
  user_login: z.string(),
  user_name: z.string(),
  game_id: z.string().nullish(),
  game_name: z.string().nullish(),
  title: z.string().nullish(),
  viewer_count: z.number().int().nonnegative(),
  started_at: z.string(),
  /** ISO 639-1, or `other`. */
  language: z.string().nullish(),
  /** With `{width}` and `{height}` placeholders. */
  thumbnail_url: z.string().nullish(),
  tags: z.array(z.string()).nullish(),
  is_mature: z.boolean().nullish(),
});
export type TwitchStreamPayload = z.infer<typeof twitchStreamSchema>;

export const twitchStreamsPageSchema = z.object({ data: z.array(twitchStreamSchema) });

/** One entry of Helix `GET /users`. */
export const twitchUserSchema = z.object({
  id: z.string(),
  login: z.string(),
  profile_image_url: z.string().nullish(),
});
export type TwitchUserPayload = z.infer<typeof twitchUserSchema>;

export const twitchUsersPageSchema = z.object({ data: z.array(twitchUserSchema) });
