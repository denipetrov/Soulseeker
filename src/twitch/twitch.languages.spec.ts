import { describe, expect, it } from 'vitest';

import { LOCALES } from '../blizzard/blizzard.constants.js';
import { twitchStreamsQuerySchema } from './dto/twitch-streams-query.dto.js';
import { twitchLanguageOf } from './twitch.languages.js';

describe('twitchLanguageOf', () => {
  it('maps every site locale to a two-letter Twitch language', () => {
    for (const locale of LOCALES) expect(twitchLanguageOf(locale)).toMatch(/^[a-z]{2}$/);
  });

  it('folds country variants into one language', () => {
    expect(twitchLanguageOf('pt_BR')).toBe('pt');
    expect(twitchLanguageOf('es_MX')).toBe('es');
    expect(twitchLanguageOf('zh_TW')).toBe('zh');
    expect(twitchLanguageOf('en_GB')).toBe('en');
  });
});

describe('twitchStreamsQuerySchema', () => {
  it('lowercases, dedupes and sorts featured logins', () => {
    const query = twitchStreamsQuerySchema.parse({ featured: ' Beta, alpha,beta ,' });

    expect(query).toEqual({ locale: 'en_US', featured: ['alpha', 'beta'] });
  });

  it('answers no featured logins when none are given', () => {
    expect(twitchStreamsQuerySchema.parse({}).featured).toEqual([]);
  });
});
