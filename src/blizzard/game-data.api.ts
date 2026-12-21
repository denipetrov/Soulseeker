import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { fillPath } from '../common/utils/path-template.js';
import type { Env } from '../config/env.schema.js';
import { isRegion, type NamespaceKind, type Region } from './blizzard.constants.js';
import { BlizzardApiError } from './http/blizzard-api.error.js';
import { BlizzardHttpService } from './http/blizzard-http.service.js';
import {
  achievementIndexSchema,
  achievementMediaSchema,
  achievementSchema,
  type AchievementIndexEntry,
} from './schemas/achievement.schema.js';
import {
  journalEncounterIndexSchema,
  journalExpansionIndexSchema,
  journalExpansionSchema,
  journalInstanceIndexSchema,
  journalInstanceSchema,
  keystoneAffixIndexSchema,
  keystoneDungeonIndexSchema,
  playableClassIndexSchema,
  playableRaceIndexSchema,
  playableMediaSchema,
  playableRaceSchema,
  playableSpecializationIndexSchema,
  playableSpecializationSchema,
  namedRecordSchema,
  pvpTalentIndexSchema,
  pvpTalentSchema,
  pvpTierIndexSchema,
  pvpTierSchema,
  talentTreeIndexSchema,
  type NamedEntry,
} from './schemas/game-data-index.schema.js';

/** A spec's record, as `SpecsJob` reads it. */
export interface PlayableSpecialization {
  classId: number;
  role: string;
  heroTalents: NamedEntry[];
}

/** A race's record, as `SpecsJob` reads it. */
export interface PlayableRaceRecord {
  faction: string;
  isAlliedRace: boolean;
  classIds: number[];
}

/** A rated PvP tier's record, as `SpecsJob` reads it. */
export interface PvpTierRecord {
  id: number;
  name: Record<string, string>;
  /** Blizzard's bracket type: `ARENA_2v2`, `ARENA_3v3`, `BATTLEGROUNDS`, `SHUFFLE`, `BLITZ`. */
  bracketType: string;
  minRating: number;
  /** Null for the top tier (Blizzard's 0): no ceiling. */
  maxRating: number | null;
}

/** What `GameDataApi.record` reads by id. */
export type GameRecordKind = 'item' | 'spell';

/** One Game Data index: path, namespace and the list it holds. */
interface IndexSpec {
  path: keyof Env;
  namespace: NamespaceKind;
  read: (payload: unknown) => NamedEntry[];
}

const INDEXES = {
  classes: {
    path: 'BLIZZARD_PATH_PLAYABLE_CLASSES',
    namespace: 'static',
    read: (payload) => playableClassIndexSchema.parse(payload).classes,
  },
  specializations: {
    path: 'BLIZZARD_PATH_PLAYABLE_SPECIALIZATIONS',
    namespace: 'static',
    read: (payload) => playableSpecializationIndexSchema.parse(payload).character_specializations,
  },
  races: {
    path: 'BLIZZARD_PATH_PLAYABLE_RACES',
    namespace: 'static',
    read: (payload) => playableRaceIndexSchema.parse(payload).races,
  },
  heroTalentTrees: {
    path: 'BLIZZARD_PATH_TALENT_TREES',
    namespace: 'static',
    read: (payload) => talentTreeIndexSchema.parse(payload).hero_talent_trees,
  },
  keystoneAffixes: {
    path: 'BLIZZARD_PATH_KEYSTONE_AFFIXES',
    namespace: 'static',
    read: (payload) => keystoneAffixIndexSchema.parse(payload).affixes,
  },
  // Dungeons are a season's, so they live in the dynamic namespace.
  keystoneDungeons: {
    path: 'BLIZZARD_PATH_KEYSTONE_DUNGEONS',
    namespace: 'dynamic',
    read: (payload) => keystoneDungeonIndexSchema.parse(payload).dungeons,
  },
  journalInstances: {
    path: 'BLIZZARD_PATH_JOURNAL_INSTANCES',
    namespace: 'static',
    read: (payload) => journalInstanceIndexSchema.parse(payload).instances,
  },
  journalEncounters: {
    path: 'BLIZZARD_PATH_JOURNAL_ENCOUNTERS',
    namespace: 'static',
    read: (payload) => journalEncounterIndexSchema.parse(payload).encounters,
  },
} as const satisfies Record<string, IndexSpec>;

export type GameDataIndex = keyof typeof INDEXES;
export const GAME_DATA_INDEXES = Object.keys(INDEXES) as GameDataIndex[];

/**
 * Blizzard's Game Data indexes, each asked with no locale so every name comes
 * in every language Blizzard has (`en_US`, `es_ES`, `pt_BR`, `fr_FR`, `de_DE`,
 * `ru_RU`, `ko_KR`, `zh_CN`, …) in one request. Read from the region the token
 * is asked for (`BLIZZARD_REGION`): these lists are the same in every region.
 */
@Injectable()
export class GameDataApi {
  private readonly region: Region;
  private readonly paths: Record<GameDataIndex, string>;
  private readonly achievementPaths: { index: string; one: string; media: string };
  private readonly specializationPath: string;
  private readonly racePath: string;
  private readonly journalPaths: { expansions: string; expansion: string; instance: string };
  private readonly mediaPaths: { class: string; specialization: string };
  private readonly pvpTierPaths: { index: string; one: string };
  private readonly pvpTalentPaths: { index: string; one: string };
  private readonly recordPaths: Record<GameRecordKind, { one: string; media: string }>;

  constructor(
    private readonly http: BlizzardHttpService,
    config: ConfigService<Env, true>,
  ) {
    // `cn` issues tokens but has no Game Data on the global hosts: read the US one then.
    const region = config.get('BLIZZARD_REGION', { infer: true });
    this.region = isRegion(region) ? region : 'us';
    this.paths = Object.fromEntries(
      GAME_DATA_INDEXES.map((index) => [index, config.get(INDEXES[index].path, { infer: true })]),
    ) as Record<GameDataIndex, string>;
    this.achievementPaths = {
      index: config.get('BLIZZARD_PATH_ACHIEVEMENTS', { infer: true }),
      one: config.get('BLIZZARD_PATH_ACHIEVEMENT', { infer: true }),
      media: config.get('BLIZZARD_PATH_ACHIEVEMENT_MEDIA', { infer: true }),
    };
    this.specializationPath = config.get('BLIZZARD_PATH_PLAYABLE_SPECIALIZATION', {
      infer: true,
    });
    this.racePath = config.get('BLIZZARD_PATH_PLAYABLE_RACE', { infer: true });
    this.journalPaths = {
      expansions: config.get('BLIZZARD_PATH_JOURNAL_EXPANSIONS', { infer: true }),
      expansion: config.get('BLIZZARD_PATH_JOURNAL_EXPANSION', { infer: true }),
      instance: config.get('BLIZZARD_PATH_JOURNAL_INSTANCE', { infer: true }),
    };
    this.mediaPaths = {
      class: config.get('BLIZZARD_PATH_PLAYABLE_CLASS_MEDIA', { infer: true }),
      specialization: config.get('BLIZZARD_PATH_PLAYABLE_SPECIALIZATION_MEDIA', { infer: true }),
    };
    this.pvpTierPaths = {
      index: config.get('BLIZZARD_PATH_PVP_TIERS', { infer: true }),
      one: config.get('BLIZZARD_PATH_PVP_TIER', { infer: true }),
    };
    this.pvpTalentPaths = {
      index: config.get('BLIZZARD_PATH_PVP_TALENTS', { infer: true }),
      one: config.get('BLIZZARD_PATH_PVP_TALENT', { infer: true }),
    };
    this.recordPaths = {
      item: {
        one: config.get('BLIZZARD_PATH_ITEM', { infer: true }),
        media: config.get('BLIZZARD_PATH_ITEM_MEDIA', { infer: true }),
      },
      spell: {
        one: config.get('BLIZZARD_PATH_SPELL', { infer: true }),
        media: config.get('BLIZZARD_PATH_SPELL_MEDIA', { infer: true }),
      },
    };
  }

  /** One index's entries, each `{ id, name: { <locale>: <name> } }`. */
  async index(index: GameDataIndex): Promise<NamedEntry[]> {
    const payload = await this.http.get(this.region, this.paths[index], {
      namespace: INDEXES[index].namespace,
      locale: null,
    });

    return INDEXES[index].read(payload);
  }

  /**
   * Every achievement's id and English name: one request, ~1.3 MB. In English
   * only, not every language as the indexes above: matched against Raider.io's
   * English boss names, and ten times smaller.
   */
  async achievements(): Promise<AchievementIndexEntry[]> {
    const payload = await this.http.get(this.region, this.achievementPaths.index, {
      namespace: 'static',
      locale: 'en_US',
    });

    return achievementIndexSchema.parse(payload).achievements;
  }

  /** One achievement's English description; null when it has none. */
  async achievementDescription(id: number): Promise<string | null> {
    const payload = await this.http.get(
      this.region,
      fillPath(this.achievementPaths.one, { achievementId: id }),
      { namespace: 'static', locale: 'en_US' },
    );

    return achievementSchema.parse(payload).description ?? null;
  }

  /**
   * One specialization's class id, role type (`TANK`, `HEALER`, `DAMAGE`) and
   * hero talent trees, each named in every language; null when Blizzard has no
   * such spec (404): one it lists but has not released.
   */
  async playableSpecialization(id: number): Promise<PlayableSpecialization | null> {
    try {
      const payload = await this.http.get(
        this.region,
        fillPath(this.specializationPath, { specializationId: id }),
        { namespace: 'static', locale: null },
      );
      const spec = playableSpecializationSchema.parse(payload);

      return {
        classId: spec.playable_class.id,
        role: spec.role.type,
        heroTalents: spec.hero_talent_trees ?? [],
      };
    } catch (error) {
      if (error instanceof BlizzardApiError && error.isNotFound) return null;
      throw error;
    }
  }

  /** One race: its faction type (`ALLIANCE`, `HORDE`, `NEUTRAL`), allied-race flag and class ids. */
  async playableRace(id: number): Promise<PlayableRaceRecord> {
    const payload = await this.http.get(this.region, fillPath(this.racePath, { raceId: id }), {
      namespace: 'static',
      locale: null,
    });
    const race = playableRaceSchema.parse(payload);

    return {
      faction: race.faction.type,
      isAlliedRace: race.is_allied_race ?? false,
      classIds: (race.playable_classes ?? []).map((cls) => cls.id),
    };
  }

  /** The encounter journal's tiers, named in every language: the expansions and "Current Season". */
  async journalExpansions(): Promise<NamedEntry[]> {
    const payload = await this.http.get(this.region, this.journalPaths.expansions, {
      namespace: 'static',
      locale: null,
    });

    return journalExpansionIndexSchema.parse(payload).tiers;
  }

  /** The journal instance ids (dungeons, then raids) a tier lists. */
  async journalExpansionInstances(id: number): Promise<number[]> {
    const payload = await this.http.get(
      this.region,
      fillPath(this.journalPaths.expansion, { expansionId: id }),
      { namespace: 'static', locale: 'en_US' },
    );
    const tier = journalExpansionSchema.parse(payload);

    return [...(tier.dungeons ?? []), ...(tier.raids ?? [])].map((instance) => instance.id);
  }

  /** The journal tier an instance belongs to; null when Blizzard names none. */
  async journalInstanceExpansion(id: number): Promise<number | null> {
    const payload = await this.http.get(
      this.region,
      fillPath(this.journalPaths.instance, { instanceId: id }),
      { namespace: 'static', locale: 'en_US' },
    );

    return journalInstanceSchema.parse(payload).expansion?.id ?? null;
  }

  /** The URL of a class's icon on Blizzard's render server; null when it has none. */
  async playableClassIcon(id: number): Promise<string | null> {
    return this.mediaIcon(fillPath(this.mediaPaths.class, { classId: id }));
  }

  /** The URL of a spec's icon on Blizzard's render server; null when it has none. */
  async playableSpecializationIcon(id: number): Promise<string | null> {
    return this.mediaIcon(fillPath(this.mediaPaths.specialization, { specializationId: id }));
  }

  /** The rated PvP tiers' ids. */
  async pvpTierIds(): Promise<number[]> {
    const payload = await this.http.get(this.region, this.pvpTierPaths.index, {
      namespace: 'static',
      locale: 'en_US',
    });

    return pvpTierIndexSchema.parse(payload).tiers.map((tier) => tier.id);
  }

  /** One rated PvP tier: its bracket type and rating band, named in every language. */
  async pvpTier(id: number): Promise<PvpTierRecord> {
    const payload = await this.http.get(
      this.region,
      fillPath(this.pvpTierPaths.one, { pvpTierId: id }),
      { namespace: 'static', locale: null },
    );
    const tier = pvpTierSchema.parse(payload);

    return {
      id: tier.id,
      name: tier.name,
      bracketType: tier.bracket.type,
      minRating: tier.min_rating,
      maxRating: tier.max_rating > 0 ? tier.max_rating : null,
    };
  }

  /** Every PvP talent, named in every language. */
  async pvpTalents(): Promise<NamedEntry[]> {
    const payload = await this.http.get(this.region, this.pvpTalentPaths.index, {
      namespace: 'static',
      locale: null,
    });

    return pvpTalentIndexSchema.parse(payload).pvp_talents;
  }

  /** The id of the spell a PvP talent grants; null when Blizzard names none. */
  async pvpTalentSpell(id: number): Promise<number | null> {
    const payload = await this.http.get(
      this.region,
      fillPath(this.pvpTalentPaths.one, { pvpTalentId: id }),
      { namespace: 'static', locale: 'en_US' },
    );

    return pvpTalentSchema.parse(payload).spell?.id ?? null;
  }

  /** An item's or spell's name in every language; null when Blizzard has no such record. */
  async recordNames(kind: GameRecordKind, id: number): Promise<Record<string, string> | null> {
    try {
      const payload = await this.http.get(
        this.region,
        fillPath(this.recordPaths[kind].one, { id }),
        { namespace: 'static', locale: null },
      );

      return namedRecordSchema.parse(payload).name;
    } catch (error) {
      if (error instanceof BlizzardApiError && error.isNotFound) return null;
      throw error;
    }
  }

  /** The URL of an item's or spell's icon on Blizzard's render server; null when it has none. */
  async recordIcon(kind: GameRecordKind, id: number): Promise<string | null> {
    return this.mediaIcon(fillPath(this.recordPaths[kind].media, { id }));
  }

  /** A media record's icon: the `icon` asset, else the only one (class media has no `key`). */
  private async mediaIcon(path: string): Promise<string | null> {
    try {
      const payload = await this.http.get(this.region, path, { namespace: 'static', locale: null });
      const assets = playableMediaSchema.parse(payload).assets ?? [];

      return (assets.find((asset) => asset.key === 'icon') ?? assets[0])?.value ?? null;
    } catch (error) {
      if (error instanceof BlizzardApiError && error.isNotFound) return null;
      throw error;
    }
  }

  /** The URL of an achievement's icon on Blizzard's render server; null when it has none. */
  async achievementIcon(id: number): Promise<string | null> {
    const payload = await this.http.get(
      this.region,
      fillPath(this.achievementPaths.media, { achievementId: id }),
      { namespace: 'static', locale: null },
    );

    return (
      achievementMediaSchema.parse(payload).assets.find((a) => a.key === 'icon')?.value ?? null
    );
  }
}
