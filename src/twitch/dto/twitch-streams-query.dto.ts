import { z } from 'zod';

import { DEFAULT_LOCALE, LOCALES } from '../../blizzard/blizzard.constants.js';
import { localeSchema } from '../../localization/dto/game-names-query.dto.js';

/** Streams in one answer, featured ones included. */
export const TOP_STREAMS = 10;
export const MAX_FEATURED = TOP_STREAMS;

/** A Twitch login: what follows `twitch.tv/`. */
const LOGIN = /^[a-z0-9_]{1,25}$/;

/** `GET /twitch/streams?locale=de_DE[&featured=login1,login2]` */
export const twitchStreamsQuerySchema = z.object({
  locale: localeSchema.default(DEFAULT_LOCALE).meta({
    description:
      'The site’s language, as Blizzard spells it (`de_DE`; any case, `-` or `_`). Mapped to ' +
      'Twitch’s broadcaster language: `de_DE` is `de`, `pt_BR` and `pt_PT` are `pt`. ' +
      'Defaults to `en_US`.',
    enum: [...LOCALES],
    example: 'de_DE',
  }),
  featured: z
    .string()
    .optional()
    .transform((value, ctx) => {
      const logins = [
        ...new Set(
          (value ?? '')
            .split(',')
            .map((login) => login.trim().toLowerCase())
            .filter(Boolean),
        ),
      ];

      const invalid = logins.filter((login) => !LOGIN.test(login));
      if (invalid.length > 0) {
        ctx.addIssue({ code: 'custom', message: 'holds a login that is not a Twitch login' });
        return z.NEVER;
      }
      if (logins.length > MAX_FEATURED) {
        ctx.addIssue({ code: 'custom', message: `lists more than ${MAX_FEATURED} logins` });
        return z.NEVER;
      }

      return logins.sort();
    })
    .meta({
      description:
        `Twitch logins, comma-separated, at most ${MAX_FEATURED}: shown first whenever they ` +
        'are live, whatever their language, game or viewer count.',
      example: 'streamer_one,streamer_two',
    }),
});

export type TwitchStreamsQuery = z.infer<typeof twitchStreamsQuerySchema>;
