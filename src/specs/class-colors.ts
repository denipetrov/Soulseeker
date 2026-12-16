/**
 * Each class's colour, by Blizzard class id, as the game's interface draws
 * class names (`RAID_CLASS_COLORS`). Blizzard's Web API has no colours, so the
 * table is kept by hand: a class Blizzard adds is served with `color: null`
 * until it is added here.
 */
export const CLASS_COLORS: Readonly<Record<number, string>> = {
  1: '#C69B6D', // Warrior
  2: '#F48CBA', // Paladin
  3: '#AAD372', // Hunter
  4: '#FFF468', // Rogue
  5: '#FFFFFF', // Priest
  6: '#C41E3A', // Death Knight
  7: '#0070DD', // Shaman
  8: '#3FC7EB', // Mage
  9: '#8788EE', // Warlock
  10: '#00FF98', // Monk
  11: '#FF7C0A', // Druid
  12: '#A330C9', // Demon Hunter
  13: '#33937F', // Evoker
};

/** The class's colour, `#C41E3A`; null for a class the table does not have yet. */
export const classColorOf = (classId: number): string | null => CLASS_COLORS[classId] ?? null;
