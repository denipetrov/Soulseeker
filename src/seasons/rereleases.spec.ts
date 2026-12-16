import { describe, expect, it } from 'vitest';

import { originalNameOf, rereleasePrefixes } from './rereleases.js';

describe('rereleasePrefixes', () => {
  it('reads a one-word prefix a raid puts before another raid’s name, Fated and Awakened always', () => {
    expect(
      rereleasePrefixes([
        'Castle Nathria',
        'Fated Castle Nathria',
        'Nerub-ar Palace',
        'Eternal Nerub-ar Palace',
        "Amirdrassil, the Dream's Hope",
        'The Voidspire',
        'Liberation of Undermine',
        'Siege of the Liberation of Undermine',
        'Mythic Castle',
        'Castle',
      ]).sort(),
    ).toEqual(['Awakened', 'Eternal', 'Fated', 'Mythic']);
  });

  it('skips a leading "The" and anything not a single capitalized word', () => {
    expect(rereleasePrefixes(['Nighthold', 'The Nighthold', 'the Nighthold']).sort()).toEqual([
      'Awakened',
      'Fated',
    ]);
  });
});

describe('originalNameOf', () => {
  it('drops a known prefix, whatever its case, and nothing else', () => {
    const prefixes = ['Fated', 'Awakened', 'Eternal'];

    expect(originalNameOf('Fated Sludgefist', prefixes)).toBe('Sludgefist');
    expect(originalNameOf('awakened Vault of the Incarnates', prefixes)).toBe(
      'Vault of the Incarnates',
    );
    expect(originalNameOf('Eternal Nerub-ar Palace', prefixes)).toBe('Nerub-ar Palace');
    expect(originalNameOf('Fatedfist', prefixes)).toBe('Fatedfist');
    expect(originalNameOf('Sludgefist', prefixes)).toBe('Sludgefist');
  });
});
