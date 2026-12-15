import { describe, expect, it } from 'vitest';

import {
  candidatesFor,
  chooseAchievement,
  lettersOf,
  mythicAchievements,
  needsDescriptions,
} from './boss-icons.matcher.js';

/** Blizzard's index as it names these (real ids, 15 December 2026). */
const INDEX = mythicAchievements([
  { id: 10823, name: "Mythic: Il'gynoth" },
  { id: 14052, name: "Mythic: Il'gynoth, Corruption Reborn" },
  { id: 11993, name: 'Mythic: Hounds of Sargeras' },
  { id: 11996, name: 'Mythic: Eonar' },
  { id: 13312, name: 'Mythic: Mekkatorque' },
  { id: 14359, name: "Mythic: Artificer Xy'mox" },
  { id: 15481, name: "Mythic: Artificer Xy'mox" },
  { id: 12830, name: 'Mythic: Zul' },
  { id: 41000, name: 'Mythic: Dimensius, the All-Devouring' },
  { id: 41001, name: 'Mythic: Dimensius, the All-Devouring Guild Run' },
  { id: 42000, name: 'Mythic: Imperator Averzian' },
  { id: 9999, name: 'Heroic: Imperator Averzian' },
]);

const DESCRIPTIONS: Record<number, string> = {
  10823:
    "Defeat Il'gynoth, the Heart of Corruption, in the Emerald Nightmare on Mythic difficulty.",
  14052: "Defeat Il'gynoth, Corruption Reborn in Ny'alotha, the Waking City on Mythic difficulty.",
  11993: 'Defeat the Hounds of Sargeras in Antorus, the Burning Throne on Mythic difficulty.',
  11996: 'Successfully defend Eonar in Antorus, the Burning Throne on Mythic difficulty.',
  13312: "Defeat Gelbin Mekkatorque in Battle of Dazar'alor on Mythic difficulty.",
  14359: "Defeat Artificer Xy'mox in Castle Nathria on Mythic difficulty.",
  15481: "Defeat Artificer Xy'mox in the Sepulcher of the First Ones on Mythic difficulty.",
  12830: 'Defeat Zul in Uldir on Mythic difficulty.',
  42000: 'Defeat Imperator Averzian in The Voidspire on Mythic difficulty.',
};

const choose = (boss: string, raid: string) =>
  chooseAchievement(boss, raid, candidatesFor(boss, INDEX), (id) => DESCRIPTIONS[id])?.id ?? null;

describe('boss icons matcher', () => {
  it('keeps only "Mythic: …" achievements, never the Guild Run copies', () => {
    const names = INDEX.map((achievement) => achievement.name);

    expect(names).not.toContain('Heroic: Imperator Averzian');
    expect(names).not.toContain('Mythic: Dimensius, the All-Devouring Guild Run');
    expect(lettersOf("Il'gynoth, The Heart")).toBe('ilgynoththeheart');
  });

  it('takes the achievement of the boss’s own raid when the name is shared', () => {
    expect(choose("Il'gynoth, The Heart of Corruption", 'The Emerald Nightmare')).toBe(10823);
    expect(choose("Il'gynoth, Corruption Reborn", "Ny'alotha, the Waking City")).toBe(14052);
    expect(choose("Artificer Xy'mox", 'Castle Nathria')).toBe(14359);
    expect(choose("Artificer Xy'mox", 'Sepulcher of the First Ones')).toBe(15481);
  });

  it('matches a short achievement name within the boss’s full one', () => {
    expect(choose('Felhounds of Sargeras', 'Antorus, the Burning Throne')).toBe(11993);
    expect(choose('Eonar the Life-Binder', 'Antorus, the Burning Throne')).toBe(11996);
    expect(choose('High Tinker Mekkatorque', "Battle of Dazar'alor")).toBe(13312);
    expect(choose('Zul, Reborn', 'Uldir')).toBe(12830);
  });

  it('matches a re-release under its original boss and raid', () => {
    expect(choose("Fated Artificer Xy'mox", 'Fated Sepulcher of the First Ones')).toBe(15481);
    expect(choose("Fated Artificer Xy'mox", 'Fated Castle Nathria')).toBe(14359);
  });

  it('takes an exact name even when the description names another raid, as a tier does', () => {
    // `tier-mn-1` bundles The Voidspire, The Dreamrift and March on Quel'Danas.
    expect(choose('Imperator Averzian', 'Midnight Season 1')).toBe(42000);
    expect(
      needsDescriptions('Imperator Averzian', candidatesFor('Imperator Averzian', INDEX)),
    ).toBe(false);
  });

  it('never takes a loose match from another raid, nor a boss with no achievement', () => {
    // "Hounds of Sargeras" is in "Felhounds of Sargeras", but not of this raid.
    expect(choose('Felhounds of Sargeras', 'Tomb of Sargeras')).toBeNull();
    expect(choose('Lord Roccor', 'Blackrock Depths')).toBeNull();
    expect(candidatesFor('Lord Roccor', INDEX)).toEqual([]);
  });
});
