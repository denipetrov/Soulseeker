import type { Locale } from '../blizzard/blizzard.constants.js';
import { nameIn, type Names } from './playable-data.js';

/** Every PvP talent's name and icon, as `PvpTalentsJob` stores them in Redis. */
export interface PvpTalentData {
  builtAt: string;
  /** By PvP talent id: the name in every language and the spell it grants. */
  talents: Record<string, { name: Names; spellId: number | null }>;
  /** Spell id → the icon's URL on Blizzard's render server. */
  icons: Record<string, string>;
}

let current: PvpTalentData | null = null;

/** Puts the talents in use on this replica (`PvpTalentsJob`, after a pass or from Redis). */
export function usePvpTalentData(data: PvpTalentData | null): void {
  current = data;
}

/** A PvP talent's icon URL; null before the first pass, or for a talent Blizzard has no icon for. */
export function pvpTalentIcon(id: number, spellId: number | null): string | null {
  const spell = spellId ?? current?.talents[id]?.spellId;

  return (spell && current?.icons[spell]) || null;
}

/** Its name in `locale`, or `fallback` (the name as stored, English) while it is not known. */
export const pvpTalentName = (id: number, locale: Locale, fallback: string): string =>
  nameIn(current?.talents[id]?.name, locale, fallback);
