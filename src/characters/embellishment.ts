/**
 * The bonus id every embellished piece of gear carries: it puts the item in the
 * "Unique-Equipped: Embellished (2)" category. The same number in every
 * language, where that text and Wowhead's are translated. On 19 December 2026
 * it was on all 410 embellished pieces of 210 characters, and on none of their
 * 3,024 other unique or crafted ones.
 */
export const EMBELLISHED_BONUS_ID = 8960;

/** What an embellished piece adds. */
export interface Embellishment {
  /** The effect's spell, for a tooltip; null when its source did not name it. */
  spellId: number | null;
  /** The effect's name; null when its source did not name it. */
  name: string | null;
}

export const isEmbellished = (bonuses: readonly unknown[] | null | undefined): boolean =>
  bonuses?.includes(EMBELLISHED_BONUS_ID) ?? false;

/** An item as Blizzard's equipment has it, named in the language it was asked in. */
export interface EquippedItemLike {
  bonus_list?: unknown;
  spells?: unknown;
}

/** The embellishment of one of Blizzard's equipped items; null when it has none. */
export function embellishmentOf(item: EquippedItemLike): Embellishment | null {
  if (!isEmbellished(item.bonus_list as unknown[] | undefined)) return null;

  const [effect] = (item.spells ?? []) as { spell?: { id?: unknown; name?: unknown } }[];
  const { id, name } = effect?.spell ?? {};

  return {
    spellId: typeof id === 'number' ? id : null,
    name: typeof name === 'string' ? name : null,
  };
}
