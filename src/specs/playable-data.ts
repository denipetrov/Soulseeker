import type { Locale } from '../blizzard/blizzard.constants.js';
import { rolesOf, type Role, type SubRole } from '../pvp/roles.js';
import { specTable } from '../pvp/specs.js';
import { classColorOf } from './class-colors.js';

/** One name in every language Blizzard has it in: `{ en_US: 'Hunter', de_DE: 'Jäger', … }`. */
export type Names = Record<string, string>;

export type Faction = 'alliance' | 'horde' | 'neutral';

export interface PlayableRace {
  /** Blizzard's race id, as `raceId` in every answer. One per faction for some races. */
  id: number;
  name: Names;
  faction: Faction;
  isAlliedRace: boolean;
  /** Blizzard class ids the race can play, only classes Blizzard has released. */
  classIds: number[];
}

export interface Expansion {
  /** Blizzard's expansion number, as `expansionId` everywhere else: 0 Classic … 11 Midnight. */
  id: number;
  /** The encounter journal's id for it (516 for Midnight). */
  journalId: number;
  name: Names;
}

/** The ladder families a PvP tier belongs to, as every PvP route spells them. */
export const PVP_TIER_BRACKETS = ['2v2', '3v3', 'rbg', 'shuffle', 'blitz'] as const;
export type PvpTierBracket = (typeof PVP_TIER_BRACKETS)[number];

/** Blizzard's bracket types on a PvP tier record, as the families above. */
export const PVP_TIER_BRACKET_TYPES: Record<string, PvpTierBracket> = {
  ARENA_2v2: '2v2',
  ARENA_3v3: '3v3',
  BATTLEGROUNDS: 'rbg',
  SHUFFLE: 'shuffle',
  BLITZ: 'blitz',
};

/** A rated PvP tier (Combatant I … Elite) on one ladder family. */
export interface PvpTier {
  id: number;
  name: Names;
  bracket: PvpTierBracket;
  minRating: number;
  /** Null for the top tier, which has no ceiling. */
  maxRating: number | null;
}

/**
 * What `SpecsJob` reads from Blizzard beside the spec table, in every
 * language, stored in Redis for every replica (`PLAYABLE_CACHE_KEY`).
 */
export interface PlayableData {
  builtAt: string;
  /** Class names and icons by Blizzard class id. */
  classes: Record<string, { name: Names; iconUrl: string | null }>;
  /** Spec names, icons and hero talent trees, by Blizzard spec id. */
  specs: Record<
    string,
    { name: Names; iconUrl: string | null; heroTalents: { id: number; name: Names }[] }
  >;
  races: PlayableRace[];
  /** Oldest first. */
  expansions: Expansion[];
  pvpTiers: PvpTier[];
}

let current: PlayableData | null = null;

/** Puts Blizzard's data in use on this replica (`SpecsJob`, after a pass or from Redis). */
export function usePlayableData(data: PlayableData | null): void {
  current = data;
}

export const playableData = (): PlayableData | null => current;

/** The name in `locale`, else in English, else `fallback`. */
export const nameIn = (names: Names | undefined, locale: Locale, fallback = ''): string =>
  names?.[locale] ?? names?.en_US ?? fallback;

/**
 * A spec's hero talent trees as players can take them. Blizzard's spec record
 * lists more: internal placeholders named `… [DNT]` ("do not translate": every
 * druid spec has two of Yellow, Pink, Blue and Red [DNT], 9–12), and the
 * shaman trees three times each (Totemic 54, 71, 74). Placeholders go; of a
 * name listed twice, the lowest id stays, the one characters carry (54–56 on
 * every shaman Rankwarden holds, 16 December 2026). By id.
 */
export function playableHeroTrees(
  trees: readonly { id: number; name: Names }[],
): { id: number; name: Names }[] {
  const byName = new Map<string, { id: number; name: Names }>();
  for (const tree of [...trees].sort((a, b) => a.id - b.id)) {
    const english = tree.name.en_US ?? '';
    if (Object.values(tree.name).some((name) => name.includes('[DNT]'))) continue;
    if (!byName.has(english)) byName.set(english, tree);
  }

  return [...byName.values()];
}

/**
 * Numbers the journal's expansion tiers as Blizzard numbers expansions
 * (`expansionId`): the journal gives each a growing id as it is added, so in
 * id order Classic is 0 and Midnight 11. `tiers` must hold only expansions:
 * the "Current Season" tier is told apart before (`SpecsJob`).
 */
export function numberExpansions(tiers: readonly { id: number; name: Names }[]): Expansion[] {
  return [...tiers]
    .sort((a, b) => a.id - b.id)
    .map((tier, index) => ({ id: index, journalId: tier.id, name: tier.name }));
}

/** The locales where Blizzard keeps the English expansion titles. */
const LATIN_LOCALES = [
  'en_US',
  'en_GB',
  'de_DE',
  'es_ES',
  'es_MX',
  'fr_FR',
  'it_IT',
  'pt_BR',
  'pt_PT',
  'ru_RU',
] as const;

/**
 * Corrections to the journal's tier names, by `expansionId` and locale. Each
 * is Blizzard's own name elsewhere in its data:
 *
 * - 1: the journal says "Burning Crusade"; the expansion is "The Burning
 *   Crusade", as Blizzard's achievement category names it in every one of
 *   these locales.
 * - 0: Italian "Classiche" is "Classico" in Blizzard's achievement category;
 *   Spanish (Spain) "World of Warcraft" becomes "Classic", as the journal
 *   names it in Spanish (Mexico), so both Spanish locales name it alike.
 *
 * Every other European name is English on purpose: Blizzard keeps the English
 * titles in those languages, Russian included ("Подземелья Legion"). Korean
 * and Chinese names are Blizzard's own translations. zh_TW names expansion 0
 * 艾澤拉斯 (Azeroth), as Blizzard does in its achievements too: kept.
 */
export const EXPANSION_NAME_CORRECTIONS: Record<number, Partial<Record<Locale, string>>> = {
  0: { it_IT: 'Classico', es_ES: 'Classic' },
  1: Object.fromEntries(LATIN_LOCALES.map((locale) => [locale, 'The Burning Crusade'])),
};

export interface ClassesAndSpecsResponse {
  locale: Locale;
  /** When the names, icons and hero trees were read from Blizzard; null before the first read. */
  builtAt: string | null;
  classes: {
    id: number;
    slug: string;
    name: string;
    /** The class colour, `#C41E3A`; null for a class Soulseeker has no colour for yet. */
    color: string | null;
    iconUrl: string | null;
    specs: {
      id: number;
      slug: string;
      name: string;
      role: Role;
      subRole: SubRole | null;
      iconUrl: string | null;
      heroTalents: { id: number; name: string }[];
    }[];
  }[];
}

/**
 * Every class and its specs exactly as validation accepts them (the spec
 * table), named in `locale`, each spec with its hero talent trees.
 */
export function classesAndSpecs(locale: Locale): ClassesAndSpecsResponse {
  const data = current;
  const { classes, specs } = specTable();

  return {
    locale,
    builtAt: data?.builtAt ?? null,
    classes: classes.map((cls) => {
      const stored = data?.classes[cls.id];
      return {
        id: cls.id,
        slug: cls.slug,
        name: nameIn(stored?.name, locale, cls.name),
        color: classColorOf(cls.id),
        iconUrl: stored?.iconUrl ?? null,
        specs: specs
          .filter((spec) => spec.class === cls.slug)
          .map((spec) => {
            const storedSpec = data?.specs[spec.id];
            return {
              id: spec.id,
              slug: spec.slug,
              name: nameIn(storedSpec?.name, locale, spec.name),
              role: spec.role,
              subRole: rolesOf(spec.class, spec.slug)?.subRole ?? null,
              iconUrl: storedSpec?.iconUrl ?? null,
              heroTalents: (storedSpec?.heroTalents ?? []).map((tree) => ({
                id: tree.id,
                name: nameIn(tree.name, locale),
              })),
            };
          }),
      };
    }),
  };
}

export interface RacesResponse {
  locale: Locale;
  builtAt: string;
  races: {
    id: number;
    name: string;
    faction: Faction;
    isAlliedRace: boolean;
    classIds: number[];
  }[];
}

/** Every race Blizzard lists, by id; null before the first read. */
export function races(locale: Locale): RacesResponse | null {
  const data = current;
  if (!data) return null;

  return {
    locale,
    builtAt: data.builtAt,
    races: data.races.map((race) => ({ ...race, name: nameIn(race.name, locale) })),
  };
}

export interface ExpansionsResponse {
  locale: Locale;
  builtAt: string;
  expansions: { id: number; journalId: number; name: string }[];
}

/** Every expansion, newest first, with the corrections above; null before the first read. */
export function expansions(locale: Locale): ExpansionsResponse | null {
  const data = current;
  if (!data) return null;

  return {
    locale,
    builtAt: data.builtAt,
    expansions: [...data.expansions].reverse().map((expansion) => ({
      ...expansion,
      name: EXPANSION_NAME_CORRECTIONS[expansion.id]?.[locale] ?? nameIn(expansion.name, locale),
    })),
  };
}

export interface PvpTiersResponse {
  locale: Locale;
  builtAt: string;
  /** Each family's tiers, lowest first. Neighbouring bands overlap by 25, as in the game. */
  brackets: Record<
    PvpTierBracket,
    { id: number; name: string; minRating: number; maxRating: number | null }[]
  >;
}

/** The rated tiers of each ladder family; null before the first read. */
export function pvpTiers(locale: Locale): PvpTiersResponse | null {
  const data = current;
  if (!data) return null;

  const brackets = Object.fromEntries(
    PVP_TIER_BRACKETS.map((bracket) => [
      bracket,
      data.pvpTiers
        .filter((tier) => tier.bracket === bracket)
        .sort((a, b) => a.minRating - b.minRating)
        .map((tier) => ({
          id: tier.id,
          name: nameIn(tier.name, locale),
          minRating: tier.minRating,
          maxRating: tier.maxRating,
        })),
    ]),
  ) as PvpTiersResponse['brackets'];

  return { locale, builtAt: data.builtAt, brackets };
}
