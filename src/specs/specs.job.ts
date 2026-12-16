import {
  Injectable,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SpecRole } from '@denipetrov/spirit-link/constants';
import { RunLogger } from '@denipetrov/spirit-link/logging';

import { GameDataApi, type PlayableRaceRecord } from '../blizzard/game-data.api.js';
import type { NamedEntry } from '../blizzard/schemas/game-data-index.schema.js';
import { isKnownRace, useRaceIds, type RaceIds } from '../characters/races.js';
import { describeError } from '../common/utils/errors.js';
import type { Env } from '../config/env.schema.js';
import { hasSubRole } from '../pvp/roles.js';
import {
  SEED_SPEC_TABLE,
  slugOfName,
  useSpecTable,
  type GameClass,
  type GameSpec,
  type SpecTable,
} from '../pvp/specs.js';
import { CacheService } from '../redis/cache.service.js';
import { DailyPass } from '../redis/daily-pass.js';
import { RedisService } from '../redis/redis.service.js';
import {
  numberExpansions,
  playableHeroTrees,
  PVP_TIER_BRACKET_TYPES,
  usePlayableData,
  type Expansion,
  type Faction,
  type PlayableData,
  type PlayableRace,
  type PvpTier,
} from './playable-data.js';

/** The specs pass covers one thing, Blizzard's lists: done is done for the day. */
const SPECS_PASS_FINGERPRINT = 'lists';

/** Blizzard's table in Redis, under the cache prefix: one value for every replica. */
export const SPECS_CACHE_KEY = 'game:specs';
/** Races Blizzard lists that `src/characters/races.ts` lacks, by English name. */
export const RACES_CACHE_KEY = 'game:races';
/**
 * Names in every language, icons, hero trees, races, expansions and PvP tiers
 * (`PlayableData`). The version changes with the shape, so a replica never
 * reads a value written in an older one.
 */
export const PLAYABLE_CACHE_KEY = 'game:playable:v2';
/** Kept long past the daily pass that renews it, so a pass that cannot run takes nothing away. */
const SPECS_TTL_SECONDS = 30 * 86_400;
/** Blizzard records read at once. */
const CONCURRENCY = 4;

/** Blizzard's role types, as this service spells roles. */
const ROLES_BY_TYPE: Record<string, SpecRole> = {
  TANK: SpecRole.Tank,
  HEALER: SpecRole.Healer,
  DAMAGE: SpecRole.Dps,
};

const FACTIONS: Record<string, Faction> = {
  ALLIANCE: 'alliance',
  HORDE: 'horde',
  NEUTRAL: 'neutral',
};

/** What one pass did. */
export interface SpecsPass {
  classes: number;
  specs: number;
  /** Specs Blizzard has that spirit-link does not. */
  beyondSeed: string[];
  /** Specs Blizzard lists without a record (404): not released yet. */
  unreleased: number;
  /** Races Blizzard lists that the seed does not, by English name. */
  newRaces: string[];
  races: number;
  expansions: number;
  pvpTiers: number;
  /** Blizzard requests the pass made. */
  requests: number;
}

/** `work` over `items`, `CONCURRENCY` at a time, in the items' order. */
async function inPool<T, R>(items: readonly T[], work: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array<R>(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: CONCURRENCY }, async () => {
      while (next < items.length) {
        const index = next++;
        results[index] = await work(items[index]!);
      }
    }),
  );
  return results;
}

/**
 * Keeps the spec table (`src/pvp/specs.ts`), the race ids
 * (`src/characters/races.ts`) and `PlayableData` (`GET /classes-and-specs`,
 * `/races`, `/expansions`, `/pvp/tiers`) in step with Blizzard, so a class or spec Blizzard
 * adds is accepted by the filters, listed on the tier lists and hero talents,
 * and named on the PvE boards, and a new race gets its id on character pages,
 * without a deploy.
 *
 * - Each replica, at start-up and every `SPECS_RETRY_SECONDS` (an hour), takes
 *   what is stored in Redis (`ss:cache:game:specs`, `…:races`, `…:playable`),
 *   then runs a pass unless one finished within `SPECS_REFRESH_SECONDS`
 *   (`ss:job:specs:done`). One replica runs it, holding `ss:job:specs:lock`
 *   (10 minutes, so a killed pod does not block the day). A pass that fails
 *   stamps nothing, so another look within the hour retries.
 * - Specs: the class and spec indexes, then every spec's record (its class,
 *   role and hero talent trees, placeholders and repeats left out:
 *   `playableHeroTrees`), and every class's and spec's icon. A spec Blizzard
 *   lists without a record (404)
 *   is not released and not taken: on 16 December 2026 Witch, Slayer and
 *   Inquisitor. A spec counts only with a class Blizzard lists. The table
 *   never drops below spirit-link's (`useSpecTable`).
 * - Races: the race index, then every race's record (faction, allied race,
 *   classes; classes Blizzard has not released are left out). A name the hand
 *   list lacks takes its id, or one per faction when Blizzard lists it twice
 *   (Pandaren, Dracthyr, Earthen); the hand list always wins (`useRaceIds`).
 * - Expansions: the encounter journal's tiers. One of them, "Current Season",
 *   is no expansion: it lists instances that belong to others. A tier is kept
 *   when one of its instances names it as its expansion; its least-shared
 *   instances are asked first, so a real tier costs one request. Kept tiers in
 *   journal id order are numbered from 0, as `expansionId` (Midnight is 11).
 * - PvP tiers: the tier index, then every tier's record (bracket type and
 *   rating band). A bracket type this service has no family for is logged and
 *   left out.
 * - About 220 Blizzard requests a day, in about 15 s, on 16 December 2026:
 *   5 indexes, 43 spec, 31 race, 13 journal tier and 45 PvP tier records,
 *   13 class and 40 spec icons, and the instance records that tell the
 *   journal tiers apart.
 * - Blizzard has no melee and ranged: a damage spec spirit-link lacks matches
 *   `role=dps` but neither sub-role, and each pass logs it at warn until a
 *   spirit-link release lists it.
 */
@Injectable()
export class SpecsJob implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly daily: DailyPass;
  private readonly logger = new RunLogger(SpecsJob.name);
  private readonly enabled: boolean;
  private readonly refreshSeconds: number;
  private readonly checkMs: number;
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly gameData: GameDataApi,
    private readonly cache: CacheService,
    redis: RedisService,
    config: ConfigService<Env, true>,
  ) {
    this.enabled = config.get('SPECS_ENABLED', { infer: true });
    this.refreshSeconds = config.get('SPECS_REFRESH_SECONDS', { infer: true });
    this.checkMs = config.get('SPECS_RETRY_SECONDS', { infer: true }) * 1000;
    this.daily = new DailyPass(redis, 'specs', this.logger);
  }

  onApplicationBootstrap(): void {
    // Not awaited: the service answers on spirit-link's list until the table loads.
    if (this.enabled) this.schedule(0);
  }

  onApplicationShutdown(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  /** Takes what is stored, then runs a pass if this replica gets the day's claim. */
  async check(): Promise<SpecsPass | null> {
    await this.loadStored();
    const token = await this.daily.begin(SPECS_PASS_FINGERPRINT);
    if (!token) return null;

    let complete = false;
    try {
      const pass = await this.pass();
      complete = true;
      return pass;
    } finally {
      await this.daily.end(token, complete, SPECS_PASS_FINGERPRINT, this.refreshSeconds);
    }
  }

  /** What Redis holds, put in use; false when there is no spec table (or no Redis). */
  async loadStored(): Promise<boolean> {
    const [stored, races, playable] = await Promise.all([
      this.cache.get<SpecTable>(SPECS_CACHE_KEY),
      this.cache.get<RaceIds>(RACES_CACHE_KEY),
      this.cache.get<PlayableData>(PLAYABLE_CACHE_KEY),
    ]);
    if (races) useRaceIds(races);
    if (playable) usePlayableData(playable);
    if (!stored) return false;

    useSpecTable(stored);
    return true;
  }

  /** Reads Blizzard's lists, stores them for every replica and puts them in use. */
  async pass(): Promise<SpecsPass> {
    let requests = 0;
    const counted = <T>(request: () => Promise<T>) => {
      requests += 1;
      return request();
    };

    const [classIndex, specIndex, raceIndex, tiers, pvpTierIds] = await Promise.all([
      counted(() => this.gameData.index('classes')),
      counted(() => this.gameData.index('specializations')),
      counted(() => this.gameData.index('races')),
      counted(() => this.gameData.journalExpansions()),
      counted(() => this.gameData.pvpTierIds()),
    ]);

    const classes: GameClass[] = classIndex.flatMap((entry) => {
      const name = entry.name.en_US;
      return name ? [{ id: entry.id, slug: slugOfName(name), name }] : [];
    });
    const classById = new Map(classes.map((cls) => [cls.id, cls]));
    const seed = new Set(SEED_SPEC_TABLE.specs.map((spec) => spec.id));

    const specEntries = specIndex.filter((entry) => entry.name.en_US);
    const specRecords = await inPool(specEntries, (entry) =>
      counted(() => this.gameData.playableSpecialization(entry.id)),
    );
    const specs: GameSpec[] = [];
    const specData: PlayableData['specs'] = {};
    let unreleased = 0;
    specEntries.forEach((entry, index) => {
      const record = specRecords[index];
      const cls = record ? classById.get(record.classId) : undefined;
      const role = record ? ROLES_BY_TYPE[record.role] : undefined;
      const name = entry.name.en_US!;
      if (!record || !cls) {
        unreleased += 1;
        return;
      }
      if (!role) {
        this.logger.warn(`Spec ${name} (${entry.id}) has an unknown role ${record.role}`);
        return;
      }
      specs.push({
        id: entry.id,
        slug: slugOfName(name),
        name,
        classId: cls.id,
        class: cls.slug,
        role,
      });
      specData[entry.id] = {
        name: entry.name,
        iconUrl: null,
        heroTalents: playableHeroTrees(record.heroTalents),
      };
    });

    const classIcons = await inPool(classIndex, (entry) =>
      counted(() => this.gameData.playableClassIcon(entry.id)),
    );
    const specIds = Object.keys(specData).map(Number);
    const specIcons = await inPool(specIds, (id) =>
      counted(() => this.gameData.playableSpecializationIcon(id)),
    );
    specIds.forEach((id, index) => {
      specData[id]!.iconUrl = specIcons[index] ?? null;
    });

    const raceRecords = await inPool(raceIndex, (entry) =>
      counted(() => this.gameData.playableRace(entry.id)),
    );
    const playableRaces = this.playableRaces(raceIndex, raceRecords, classById);
    const races = this.newRaces(playableRaces);
    const expansions = await this.expansions(tiers, counted);
    const pvpTiers = await this.pvpTiers(pvpTierIds, counted);

    const table: SpecTable = { classes, specs };
    const playable: PlayableData = {
      builtAt: new Date().toISOString(),
      classes: Object.fromEntries(
        classIndex.map((entry, index) => [
          entry.id,
          { name: entry.name, iconUrl: classIcons[index] ?? null },
        ]),
      ),
      specs: specData,
      races: playableRaces,
      expansions,
      pvpTiers,
    };
    await Promise.all([
      this.cache.set(SPECS_CACHE_KEY, table, SPECS_TTL_SECONDS),
      this.cache.set(RACES_CACHE_KEY, races, SPECS_TTL_SECONDS),
      this.cache.set(PLAYABLE_CACHE_KEY, playable, SPECS_TTL_SECONDS),
    ]);
    useSpecTable(table);
    useRaceIds(races);
    usePlayableData(playable);

    const beyondSeed = table.specs.filter((spec) => !seed.has(spec.id));
    const noSubRole = beyondSeed.filter(
      (spec) => spec.role === SpecRole.Dps && !hasSubRole(spec.id),
    );
    if (noSubRole.length > 0) {
      this.logger.warn(
        `Damage specs without melee or ranged in spirit-link (role=dps only, no subRole): ` +
          noSubRole.map((spec) => `${spec.class}-${spec.slug} (${spec.id})`).join(', '),
      );
    }
    this.logger.log(
      `Specs: ${table.classes.length} classes, ${table.specs.length} specs ` +
        `(${beyondSeed.length} beyond spirit-link, ${unreleased} unreleased), ` +
        `${playableRaces.length} races (${Object.keys(races).length} new), ` +
        `${expansions.length} expansions, ${pvpTiers.length} PvP tiers, ${requests} Blizzard requests`,
    );

    return {
      classes: table.classes.length,
      specs: table.specs.length,
      beyondSeed: beyondSeed.map((spec) => `${spec.class}-${spec.slug}`),
      newRaces: Object.keys(races),
      unreleased,
      races: playableRaces.length,
      expansions: expansions.length,
      pvpTiers: pvpTiers.length,
      requests,
    };
  }

  /** Every race with its record, by id; classes Blizzard has not released are left out. */
  private playableRaces(
    index: NamedEntry[],
    records: PlayableRaceRecord[],
    classById: ReadonlyMap<number, GameClass>,
  ): PlayableRace[] {
    return index
      .flatMap((entry, position) => {
        const record = records[position]!;
        const faction = FACTIONS[record.faction];
        if (!faction) {
          this.logger.warn(`Race ${entry.id} has an unknown faction ${record.faction}`);
          return [];
        }
        return [
          {
            id: entry.id,
            name: entry.name,
            faction,
            isAlliedRace: record.isAlliedRace,
            classIds: record.classIds.filter((id) => classById.has(id)).sort((a, b) => a - b),
          },
        ];
      })
      .sort((a, b) => a.id - b.id);
  }

  /**
   * The races the hand list lacks, by English name. A name with one id takes
   * it; a name with several (one per faction, as Pandaren, Dracthyr, Earthen)
   * takes each faction's, the neutral one left out. A name whose factions
   * cannot be told apart is logged and skipped.
   */
  private newRaces(races: readonly PlayableRace[]): RaceIds {
    const byName = new Map<string, PlayableRace[]>();
    for (const race of races) {
      const name = race.name.en_US;
      if (!name || isKnownRace(name)) continue;
      byName.set(name, [...(byName.get(name) ?? []), race]);
    }

    const added: Record<string, number | { alliance: number; horde: number }> = {};
    for (const [name, entries] of byName) {
      if (entries.length === 1) {
        added[name] = entries[0]!.id;
        continue;
      }
      const alliance = entries.find((race) => race.faction === 'alliance');
      const horde = entries.find((race) => race.faction === 'horde');
      if (alliance && horde) {
        added[name] = { alliance: alliance.id, horde: horde.id };
      } else {
        this.logger.warn(
          `Race ${name} (${entries.map((race) => race.id).join(', ')}): factions not told apart, skipped`,
        );
      }
    }

    return added;
  }

  /**
   * The journal's tiers that are expansions, numbered as `expansionId`. A tier
   * is one when an instance it lists names it as its expansion; "Current
   * Season" lists only other expansions' instances. A tier listing nothing yet
   * (an expansion just announced) is kept.
   */
  private async expansions(
    tiers: NamedEntry[],
    counted: <T>(request: () => Promise<T>) => Promise<T>,
  ): Promise<Expansion[]> {
    const instances = await inPool(tiers, (tier) =>
      counted(() => this.gameData.journalExpansionInstances(tier.id)),
    );
    const listings = new Map<number, number>();
    for (const ids of instances) {
      for (const id of ids) listings.set(id, (listings.get(id) ?? 0) + 1);
    }

    const homes = new Map<number, Promise<number | null>>();
    const homeOf = (id: number) => {
      let home = homes.get(id);
      if (!home) {
        home = counted(() => this.gameData.journalInstanceExpansion(id));
        homes.set(id, home);
      }
      return home;
    };

    const kept = await inPool(tiers, async (tier) => {
      const ids = instances[tiers.indexOf(tier)]!;
      if (ids.length === 0) return true;
      // The instances fewest tiers list first: the likeliest to be this tier's own.
      const ordered = [...ids].sort((a, b) => listings.get(a)! - listings.get(b)! || a - b);
      for (const id of ordered) {
        if ((await homeOf(id)) === tier.id) return true;
      }
      return false;
    });

    const dropped = tiers.filter((_, index) => !kept[index]);
    if (dropped.length > 0) {
      this.logger.log(
        `Journal tiers that are no expansion: ${dropped.map((tier) => `${tier.name.en_US ?? '?'} (${tier.id})`).join(', ')}`,
      );
    }

    return numberExpansions(tiers.filter((_, index) => kept[index]));
  }

  /** Every rated PvP tier on a family this service knows, by id. */
  private async pvpTiers(
    ids: number[],
    counted: <T>(request: () => Promise<T>) => Promise<T>,
  ): Promise<PvpTier[]> {
    const records = await inPool(ids, (id) => counted(() => this.gameData.pvpTier(id)));
    const unknown = new Set<string>();
    const tiers = records.flatMap((record): PvpTier[] => {
      const bracket = PVP_TIER_BRACKET_TYPES[record.bracketType];
      if (!bracket) {
        unknown.add(record.bracketType);
        return [];
      }
      return [
        {
          id: record.id,
          name: record.name,
          bracket,
          minRating: record.minRating,
          maxRating: record.maxRating,
        },
      ];
    });
    if (unknown.size > 0) {
      this.logger.warn(`PvP tiers of unknown bracket types left out: ${[...unknown].join(', ')}`);
    }

    return tiers.sort((a, b) => a.id - b.id);
  }

  private schedule(delayMs: number): void {
    this.timer = setTimeout(() => {
      void this.check()
        .catch((error: unknown) => {
          this.logger.warn(`Specs pass failed: ${describeError(error)}`);
        })
        .finally(() => {
          if (this.timer !== null) this.schedule(this.checkMs);
        });
    }, delayMs);
    // Never what keeps the process alive.
    this.timer.unref();
  }
}
