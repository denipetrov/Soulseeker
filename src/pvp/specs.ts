import { SPECIALIZATIONS, type SpecRole } from '@denipetrov/spirit-link/constants';

/** A playable class: Blizzard's id, the slug Rankwarden stores, the English name. */
export interface GameClass {
  id: number;
  /** `deathknight`: the English name in lowercase letters only. */
  slug: string;
  /** `Death Knight`, as Blizzard and Raider.io spell it. */
  name: string;
}

/** A playable specialization of a class. */
export interface GameSpec {
  id: number;
  /** `beastmastery`. */
  slug: string;
  /** `Beast Mastery`. */
  name: string;
  classId: number;
  /** The class's slug. */
  class: string;
  role: SpecRole;
}

/** Every class and spec this service knows: what validation and every lookup read. */
export interface SpecTable {
  classes: GameClass[];
  specs: GameSpec[];
}

/**
 * The slug of a class or spec name, as Rankwarden stores it on ratings rows and
 * in ladder names: `Death Knight` → `deathknight`, `Beast Mastery` → `beastmastery`.
 */
export const slugOfName = (name: string): string =>
  name
    .normalize('NFD')
    .replace(/[^A-Za-z]/g, '')
    .toLowerCase();

/**
 * The table until Blizzard's has been read, and the floor under it: spirit-link's
 * `SPECIALIZATIONS`, the list shared with Rankwarden (40 specs of 13 classes).
 */
export const SEED_SPEC_TABLE: SpecTable = {
  classes: [
    ...new Map(
      SPECIALIZATIONS.map((spec) => [
        spec.classId,
        { id: spec.classId, slug: slugOfName(spec.className), name: spec.className },
      ]),
    ).values(),
  ],
  specs: SPECIALIZATIONS.map((spec) => ({
    id: spec.id,
    slug: slugOfName(spec.name),
    name: spec.name,
    classId: spec.classId,
    class: slugOfName(spec.className),
    role: spec.role,
  })),
};

interface IndexedTable {
  table: SpecTable;
  /** Class slugs, alphabetical. */
  classSlugs: string[];
  /** Spec slugs per class slug, alphabetical. */
  specsByClass: Map<string, string[]>;
  /** Every class and spec pair, by class then spec, alphabetical. */
  pairs: { class: string; spec: string }[];
  classById: Map<number, GameClass>;
  classBySlug: Map<string, GameClass>;
  specById: Map<number, GameSpec>;
  /** By `class-spec` slug pair. */
  specByPair: Map<string, GameSpec>;
}

function indexTable(table: SpecTable): IndexedTable {
  const classes = [...table.classes].sort((a, b) => a.slug.localeCompare(b.slug));
  const specs = [...table.specs].sort(
    (a, b) => a.class.localeCompare(b.class) || a.slug.localeCompare(b.slug),
  );
  const specsByClass = new Map(classes.map((cls) => [cls.slug, [] as string[]]));
  for (const spec of specs) specsByClass.get(spec.class)?.push(spec.slug);

  return {
    table: { classes, specs },
    classSlugs: classes.map((cls) => cls.slug),
    specsByClass,
    pairs: specs
      .filter((spec) => specsByClass.has(spec.class))
      .map((spec) => ({ class: spec.class, spec: spec.slug })),
    classById: new Map(classes.map((cls) => [cls.id, cls])),
    classBySlug: new Map(classes.map((cls) => [cls.slug, cls])),
    specById: new Map(specs.map((spec) => [spec.id, spec])),
    specByPair: new Map(specs.map((spec) => [`${spec.class}-${spec.slug}`, spec])),
  };
}

let current = indexTable(SEED_SPEC_TABLE);

/**
 * Replaces the table with Blizzard's (`SpecsJob`), over the seed: a class or
 * spec Blizzard lists wins by id, and one only the seed has stays, so the
 * table never shrinks below spirit-link's.
 */
export function useSpecTable(table: SpecTable): void {
  const classes = new Map(SEED_SPEC_TABLE.classes.map((cls) => [cls.id, cls]));
  for (const cls of table.classes) classes.set(cls.id, cls);
  const specs = new Map(SEED_SPEC_TABLE.specs.map((spec) => [spec.id, spec]));
  for (const spec of table.specs) specs.set(spec.id, spec);

  current = indexTable({ classes: [...classes.values()], specs: [...specs.values()] });
}

/** The table in use. */
export const specTable = (): SpecTable => current.table;

/** Class slugs, alphabetical: `deathknight`, `demonhunter`, … */
export const classSlugs = (): readonly string[] => current.classSlugs;

export const isClass = (slug: string): boolean => current.classBySlug.has(slug);

/** A class's spec slugs, alphabetical; empty for an unknown class. */
export const specsOf = (cls: string): readonly string[] => current.specsByClass.get(cls) ?? [];

/**
 * Whether `spec` is one of `cls`'s specs in the live table: `deathknight` and
 * `discipline` is not. A spec belongs to the class Blizzard's spec record names.
 */
export const isSpecOf = (cls: string, spec: string): boolean => specsOf(cls).includes(spec);

/** Every class and spec pair, by class then spec: what a tier list is drawn from. */
export const allSpecs = (): readonly { class: string; spec: string }[] => current.pairs;

/** The class slug of a Blizzard class id: `6` → `deathknight`; null for an unknown id. */
export const classSlugOf = (classId: number): string | null =>
  current.classById.get(classId)?.slug ?? null;

/** The spec slug of a Blizzard specialization id: `253` → `beastmastery`; null if unknown. */
export const specSlugOf = (specId: number | null): string | null =>
  specId === null ? null : (current.specById.get(specId)?.slug ?? null);

/** A spec by Blizzard's id, or null. */
export const specById = (specId: number): GameSpec | null => current.specById.get(specId) ?? null;

/** A spec by class and spec slug, or null. */
export const specOf = (cls: string, spec: string): GameSpec | null =>
  current.specByPair.get(`${cls}-${spec}`) ?? null;

/**
 * A spec by its English class and spec names, as Raider.io sends them
 * (`Death Knight`, `Frost`), or null. Both are needed: spec names repeat.
 */
export const specByNames = (className: string, specName: string): GameSpec | null =>
  specOf(slugOfName(className), slugOfName(specName));

/** Blizzard's spec id for a class and spec slug pair, or null for an unknown or missing pair. */
export function specIdOf(
  cls: string | null | undefined,
  spec: string | null | undefined,
): number | null {
  return cls && spec ? (specOf(cls, spec)?.id ?? null) : null;
}

/** Blizzard's class id for a class slug (or English name), or null for an unknown one. */
export function classIdOf(cls: string | null | undefined): number | null {
  return cls ? (current.classBySlug.get(slugOfName(cls))?.id ?? null) : null;
}
