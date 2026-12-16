import { z } from 'zod';

import { DEFAULT_LOCALE, LOCALES } from '../../blizzard/blizzard.constants.js';
import { localeSchema } from '../../localization/dto/game-names-query.dto.js';

/** `?locale=de_DE` on `/classes-and-specs`, `/races` and `/expansions`, as on `/i18n/names`. */
export const playableQuerySchema = z.object({
  locale: localeSchema.default(DEFAULT_LOCALE).meta({
    description:
      'The language of the names, as Blizzard spells it. Defaults to `en_US`; a name ' +
      'Blizzard has not translated is English.',
    enum: [...LOCALES],
    example: 'de_DE',
  }),
});
export type PlayableQuery = z.infer<typeof playableQuerySchema>;
