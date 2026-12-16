import type { Locale } from '../blizzard/blizzard.constants.js';

/**
 * The site's locales (Blizzard's) as Twitch's broadcaster languages (ISO 639-1).
 * Twitch has no country variants for these: Brazilian and European Portuguese
 * are both `pt`, Spanish from Spain and Mexico both `es`, and Simplified and
 * Traditional Chinese both `zh`.
 */
export const TWITCH_LANGUAGE_OF = {
  en_US: 'en',
  en_GB: 'en',
  es_ES: 'es',
  es_MX: 'es',
  pt_BR: 'pt',
  pt_PT: 'pt',
  fr_FR: 'fr',
  de_DE: 'de',
  ru_RU: 'ru',
  it_IT: 'it',
  ko_KR: 'ko',
  zh_CN: 'zh',
  zh_TW: 'zh',
} as const satisfies Record<Locale, string>;

/** What a language with too few live streams is filled with. */
export const FALLBACK_LANGUAGE = 'en';

export function twitchLanguageOf(locale: Locale): string {
  return TWITCH_LANGUAGE_OF[locale];
}
