import type { Locale } from '../blizzard/blizzard.constants.js';
import { rolesOf, type Role, type SubRole } from '../pvp/roles.js';
import { specTable } from '../pvp/specs.js';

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

/**
 * What `SpecsJob` reads from Blizzard beside the spec table, in every
 * language, stored in Redis for every replica (`PLAYABLE_CACHE_KEY`).
 */
export interface PlayableData {
  builtAt: string;
  /** Class names by Blizzard class id. */
  classes: Record<string, Names>;
  /** Spec names and their hero talent trees, by Blizzard spec id. */
  specs: Record<string, { name: Names; heroTalents: { id: number; name: Names }[] }>;
  races: PlayableRace[];
  /** Oldest first. */
  expansions: Expansion[];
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

export interface ClassesAndSpecsResponse {
  locale: Locale;
  /** When the names and hero trees were read from Blizzard; null before the first read. */
  builtAt: string | null;
  classes: {
    id: number;
    slug: string;
    name: string;
    specs: {
      id: number;
      slug: string;
      name: string;
      role: Role;
      subRole: SubRole | null;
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
    classes: classes.map((cls) => ({
      id: cls.id,
      slug: cls.slug,
      name: nameIn(data?.classes[cls.id], locale, cls.name),
      specs: specs
        .filter((spec) => spec.class === cls.slug)
        .map((spec) => {
          const stored = data?.specs[spec.id];
          return {
            id: spec.id,
            slug: spec.slug,
            name: nameIn(stored?.name, locale, spec.name),
            role: spec.role,
            subRole: rolesOf(spec.class, spec.slug)?.subRole ?? null,
            heroTalents: (stored?.heroTalents ?? [])
              .map((tree) => ({ id: tree.id, name: nameIn(tree.name, locale) }))
              .sort((a, b) => a.id - b.id),
          };
        }),
    })),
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

/** Every expansion, newest first; null before the first read. */
export function expansions(locale: Locale): ExpansionsResponse | null {
  const data = current;
  if (!data) return null;

  return {
    locale,
    builtAt: data.builtAt,
    expansions: [...data.expansions]
      .reverse()
      .map((expansion) => ({ ...expansion, name: nameIn(expansion.name, locale) })),
  };
}
