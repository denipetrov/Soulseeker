import { describe, expect, it } from 'vitest';

import { EMBELLISHED_BONUS_ID, embellishmentOf, isEmbellished } from './embellishment.js';

describe('embellishments', () => {
  it('knows an embellished piece by its bonus id alone', () => {
    expect(isEmbellished([13621, EMBELLISHED_BONUS_ID])).toBe(true);
    expect(isEmbellished([13621])).toBe(false);
    expect(isEmbellished(undefined)).toBe(false);
  });

  it('takes the effect from the first spell, in the language it came in', () => {
    const spells = [{ spell: { id: 1283697, name: 'Dunkelmondsiegel' }, description: 'Text' }];

    expect(embellishmentOf({ bonus_list: [EMBELLISHED_BONUS_ID], spells })).toEqual({
      spellId: 1283697,
      name: 'Dunkelmondsiegel',
    });
    // A trinket has spells too.
    expect(embellishmentOf({ bonus_list: [1], spells })).toBeNull();
    expect(embellishmentOf({ bonus_list: [EMBELLISHED_BONUS_ID] })).toEqual({
      spellId: null,
      name: null,
    });
  });
});
