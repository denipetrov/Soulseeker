import { z } from 'zod';

/**
 * A name as Game Data gives it when asked with no locale: every language at
 * once, `{ en_US: 'Hunter', de_DE: 'Jäger', … }`. A plain string (one locale
 * asked) is accepted too and read as English.
 */
export const localizedNameSchema = z
  .union([z.record(z.string(), z.string().nullable()), z.string()])
  .transform((name): Record<string, string> =>
    typeof name === 'string'
      ? { en_US: name }
      : Object.fromEntries(
          Object.entries(name).filter((entry): entry is [string, string] => Boolean(entry[1])),
        ),
  );

const named = z.looseObject({ id: z.number().int(), name: localizedNameSchema });

export type NamedEntry = z.infer<typeof named>;

export const playableClassIndexSchema = z.looseObject({ classes: z.array(named) });
export const playableSpecializationIndexSchema = z.looseObject({
  character_specializations: z.array(named),
});
export const playableRaceIndexSchema = z.looseObject({ races: z.array(named) });
/** Only the hero talent trees are read; class and spec trees carry no `id` of their own. */
export const talentTreeIndexSchema = z.looseObject({ hero_talent_trees: z.array(named) });
export const keystoneAffixIndexSchema = z.looseObject({ affixes: z.array(named) });
export const keystoneDungeonIndexSchema = z.looseObject({ dungeons: z.array(named) });
export const journalInstanceIndexSchema = z.looseObject({ instances: z.array(named) });
export const journalEncounterIndexSchema = z.looseObject({ encounters: z.array(named) });

/**
 * `data/wow/playable-specialization/{id}`: its class, role and hero talent
 * trees (every language, asked with no locale). A spec Blizzard lists but has
 * not released (Witch, Slayer, Inquisitor on 16 December 2026) answers 404.
 */
export const playableSpecializationSchema = z.looseObject({
  id: z.number().int(),
  playable_class: z.looseObject({ id: z.number().int() }),
  role: z.looseObject({ type: z.string() }),
  hero_talent_trees: z.array(named).optional(),
});

/**
 * `data/wow/playable-race/{id}`: its faction (`ALLIANCE`, `HORDE`, `NEUTRAL`),
 * whether it is an allied race, and the classes it can play. Those include
 * classes Blizzard has not released (14 and 15 on 16 December 2026).
 */
export const playableRaceSchema = z.looseObject({
  id: z.number().int(),
  faction: z.looseObject({ type: z.string() }),
  is_allied_race: z.boolean().optional(),
  playable_classes: z.array(z.looseObject({ id: z.number().int() })).optional(),
});

/** `data/wow/journal-expansion/index`: the journal's tiers, a "Current Season" one among them. */
export const journalExpansionIndexSchema = z.looseObject({ tiers: z.array(named) });

const instanceRef = z.looseObject({ id: z.number().int() });

/** `data/wow/journal-expansion/{id}`: the tier's dungeons and raids, by journal instance id. */
export const journalExpansionSchema = z.looseObject({
  id: z.number().int(),
  dungeons: z.array(instanceRef).optional(),
  raids: z.array(instanceRef).optional(),
});

/**
 * `data/wow/media/playable-class/{id}` and `…/playable-specialization/{id}`:
 * the icon on Blizzard's render server. Class media has one asset and no `key`.
 */
export const playableMediaSchema = z.looseObject({
  assets: z.array(z.looseObject({ key: z.string().optional(), value: z.string() })).optional(),
});

/** `data/wow/pvp-talent/index`: every PvP talent, one entry per spec that has it. */
export const pvpTalentIndexSchema = z.looseObject({ pvp_talents: z.array(named) });

/** `data/wow/pvp-talent/{id}`: only the spell it grants is read. */
export const pvpTalentSchema = z.looseObject({
  id: z.number().int(),
  spell: z.looseObject({ id: z.number().int() }).optional(),
});

/** `data/wow/item/{id}` and `data/wow/spell/{id}`: only the name is read. */
export const namedRecordSchema = named;

/** `data/wow/pvp-tier/index`: every rated tier of every bracket type. */
export const pvpTierIndexSchema = z.looseObject({ tiers: z.array(named) });

/**
 * `data/wow/pvp-tier/{id}`: its rating band (`max_rating` 0 for the top tier,
 * no ceiling) and bracket type (`ARENA_2v2`, `ARENA_3v3`, `BATTLEGROUNDS`,
 * `SHUFFLE`, `BLITZ`), named in every language (asked with no locale).
 */
export const pvpTierSchema = z.looseObject({
  id: z.number().int(),
  name: localizedNameSchema,
  min_rating: z.number().int(),
  max_rating: z.number().int(),
  bracket: z.looseObject({ type: z.string() }),
});

/** `data/wow/journal-instance/{id}`: only the expansion it belongs to is read. */
export const journalInstanceSchema = z.looseObject({
  id: z.number().int(),
  expansion: z.looseObject({ id: z.number().int() }).optional(),
});
