import { describe, expect, it } from 'vitest';

import { pvpRewardRankOf } from './pvp-reward-rank.js';

describe('pvpRewardRankOf', () => {
  it.each([
    ['Gladiator: Midnight Season 2', 'gladiator', null],
    ['Battle Mender: Midnight Season 2', 'battle-mender', null],
    ['Elite: Midnight Season 2', 'elite', null],
    ['Rival II: Midnight Season 2', 'rival', 2],
    ['Combatant I: Midnight Season 2', 'combatant', 1],
    ['Venomous Gladiator: Midnight Season 2', 'rank-one-arena', null],
    ['Venomous Legend: Midnight Season 2', 'rank-one-shuffle', null],
    ['Venomous Strategist: Midnight Season 2', 'rank-one-blitz', null],
    ['Forged Warlord: The War Within Season 1', 'rank-one-rbg', null],
    ['Hero of the Alliance: Draconic', 'rank-one-rbg', null],
    // Before Warlords, the season's Gladiator; season 1's has no word at all.
    ['Deadly Gladiator', 'gladiator', null],
    ['Gladiator', 'gladiator', null],
  ])('%s', (name, key, division) => {
    expect(pvpRewardRankOf(name)).toEqual({ key, division });
  });

  it('gives none for what is no rank', () => {
    for (const name of [
      'Soldier of the Horde: Warlords Season 1',
      'Swift Nether Drake',
      'Gladiators of Draenor',
      '',
    ]) {
      expect(pvpRewardRankOf(name), name).toBeNull();
    }
  });
});
