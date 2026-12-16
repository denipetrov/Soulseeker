import { SPECIALIZATIONS } from '@denipetrov/spirit-link/constants';
import { afterEach, describe, expect, it } from 'vitest';

import {
  allSpecs,
  classIdOf,
  classSlugOf,
  classSlugs,
  isClass,
  SEED_SPEC_TABLE,
  slugOfName,
  specByNames,
  specIdOf,
  specsOf,
  specSlugOf,
  useSpecTable,
} from './specs.js';

afterEach(() => useSpecTable(SEED_SPEC_TABLE));

describe('the spec table', () => {
  it('starts as spirit-link: 13 classes, 40 specs, in slug order', () => {
    expect(classSlugs()).toEqual([
      'deathknight',
      'demonhunter',
      'druid',
      'evoker',
      'hunter',
      'mage',
      'monk',
      'paladin',
      'priest',
      'rogue',
      'shaman',
      'warlock',
      'warrior',
    ]);
    expect(allSpecs()).toHaveLength(SPECIALIZATIONS.length);
    expect(specsOf('demonhunter')).toEqual(['devourer', 'havoc', 'vengeance']);
    expect(specsOf('hunter')).toEqual(['beastmastery', 'marksmanship', 'survival']);
  });

  it('maps ids, slugs and English names both ways', () => {
    expect(slugOfName('Death Knight')).toBe('deathknight');
    expect(slugOfName('Beast Mastery')).toBe('beastmastery');
    expect(classSlugOf(6)).toBe('deathknight');
    expect(specSlugOf(1480)).toBe('devourer');
    expect(specIdOf('mage', 'frost')).toBe(64);
    expect(specIdOf('deathknight', 'frost')).toBe(251);
    expect(classIdOf('evoker')).toBe(13);
    expect(specByNames('Hunter', 'Beast Mastery')?.id).toBe(253);
    expect(specByNames('Death Knight', 'Frost')?.id).toBe(251);
  });

  it('takes a class and spec Blizzard adds, and never drops one of the seed', () => {
    useSpecTable({
      classes: [{ id: 14, slug: 'witch', name: 'Witch' }],
      specs: [{ id: 1496, slug: 'hex', name: 'Hex', classId: 14, class: 'witch', role: 'dps' }],
    });

    expect(isClass('witch')).toBe(true);
    expect(classSlugs()).toContain('witch');
    expect(specsOf('witch')).toEqual(['hex']);
    expect(specSlugOf(1496)).toBe('hex');
    expect(allSpecs()).toHaveLength(SPECIALIZATIONS.length + 1);
    // Blizzard's list without a seed spec: the seed's stays.
    expect(specIdOf('demonhunter', 'devourer')).toBe(1480);
  });
});
