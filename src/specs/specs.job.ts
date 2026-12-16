import {
  Injectable,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SpecRole } from '@denipetrov/spirit-link/constants';
import { RunLogger } from '@denipetrov/spirit-link/logging';

import { GameDataApi } from '../blizzard/game-data.api.js';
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
import { RedisService } from '../redis/redis.service.js';

/** Blizzard's table in Redis, under the cache prefix: one value for every replica. */
export const SPECS_CACHE_KEY = 'game:specs';
/** Kept long past the daily pass that renews it, so a pass that cannot run takes nothing away. */
const SPECS_TTL_SECONDS = 30 * 86_400;
/** Spec records read at once, for the specs the seed does not have. */
const CONCURRENCY = 4;

/** Blizzard's role types, as this service spells roles. */
const ROLES_BY_TYPE: Record<string, SpecRole> = {
  TANK: SpecRole.Tank,
  HEALER: SpecRole.Healer,
  DAMAGE: SpecRole.Dps,
};

/** What one pass did. */
export interface SpecsPass {
  classes: number;
  specs: number;
  /** Specs Blizzard has that spirit-link does not. */
  beyondSeed: string[];
  /** Specs Blizzard lists without a record (404): not released yet. */
  unreleased: number;
  /** Blizzard requests the pass made. */
  requests: number;
}

/**
 * Keeps the spec table (`src/pvp/specs.ts`) in step with Blizzard, so a class
 * or spec Blizzard adds is accepted by the filters, listed on the tier lists
 * and hero talents, and named on the PvE boards, without a deploy.
 *
 * - Each replica, at start-up and every `SPECS_RETRY_SECONDS` (an hour), takes
 *   the table stored in Redis (`ss:cache:game:specs`), then runs a pass if it
 *   gets the day's claim (`ss:job:specs`, `SPECS_REFRESH_SECONDS`). A pass
 *   that fails gives the claim up, so another look within the hour retries.
 * - A pass reads Blizzard's class and spec indexes (2 requests). A spec of
 *   spirit-link's list is taken from it; only a spec it does not have costs a
 *   request for its class and role. On 16 December 2026 that is three, Witch,
 *   Slayer and Inquisitor, which Blizzard lists but answers 404 for: not
 *   released, so not taken, and asked again each pass until they are.
 * - A spec counts only with a class Blizzard lists. The table never drops
 *   below spirit-link's (`useSpecTable`).
 * - Blizzard has no melee and ranged: a damage spec spirit-link lacks matches
 *   `role=dps` but neither sub-role, and each pass logs it at warn until a
 *   spirit-link release lists it.
 */
@Injectable()
export class SpecsJob implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new RunLogger(SpecsJob.name);
  private readonly enabled: boolean;
  private readonly refreshSeconds: number;
  private readonly checkMs: number;
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly gameData: GameDataApi,
    private readonly cache: CacheService,
    private readonly redis: RedisService,
    config: ConfigService<Env, true>,
  ) {
    this.enabled = config.get('SPECS_ENABLED', { infer: true });
    this.refreshSeconds = config.get('SPECS_REFRESH_SECONDS', { infer: true });
    this.checkMs = config.get('SPECS_RETRY_SECONDS', { infer: true }) * 1000;
  }

  onApplicationBootstrap(): void {
    // Not awaited: the service answers on spirit-link's list until the table loads.
    if (this.enabled) this.schedule(0);
  }

  onApplicationShutdown(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  /** Takes the stored table, then runs a pass if this replica gets the day's claim. */
  async check(): Promise<SpecsPass | null> {
    await this.loadStored();
    if (!(await this.claim())) return null;

    try {
      return await this.pass();
    } catch (error) {
      await this.release();
      throw error;
    }
  }

  /** The table in Redis, put in use; false when there is none (or no Redis). */
  async loadStored(): Promise<boolean> {
    const stored = await this.cache.get<SpecTable>(SPECS_CACHE_KEY);
    if (!stored) return false;

    useSpecTable(stored);
    return true;
  }

  /** Reads Blizzard's classes and specs, stores them for every replica and puts them in use. */
  async pass(): Promise<SpecsPass> {
    let requests = 0;
    const counted = <T>(request: () => Promise<T>) => {
      requests += 1;
      return request();
    };

    const [classIndex, specIndex] = await Promise.all([
      counted(() => this.gameData.index('classes')),
      counted(() => this.gameData.index('specializations')),
    ]);

    const classes: GameClass[] = classIndex.flatMap((entry) => {
      const name = entry.name.en_US;
      return name ? [{ id: entry.id, slug: slugOfName(name), name }] : [];
    });
    const classById = new Map(classes.map((cls) => [cls.id, cls]));
    const seed = new Map(SEED_SPEC_TABLE.specs.map((spec) => [spec.id, spec]));

    const specs: GameSpec[] = [];
    const unknown: { id: number; name: string }[] = [];
    for (const entry of specIndex) {
      const name = entry.name.en_US;
      if (!name) continue;
      const known = seed.get(entry.id);
      if (known) specs.push({ ...known, name, slug: slugOfName(name) });
      else unknown.push({ id: entry.id, name });
    }

    let unreleased = 0;
    const queue = [...unknown];
    const worker = async () => {
      for (let next = queue.shift(); next; next = queue.shift()) {
        const record = await counted(() => this.gameData.playableSpecialization(next.id));
        const cls = record ? classById.get(record.classId) : undefined;
        const role = record ? ROLES_BY_TYPE[record.role] : undefined;
        if (!record || !cls) {
          unreleased += 1;
          continue;
        }
        if (!role) {
          this.logger.warn(`Spec ${next.name} (${next.id}) has an unknown role ${record.role}`);
          continue;
        }
        specs.push({
          id: next.id,
          slug: slugOfName(next.name),
          name: next.name,
          classId: cls.id,
          class: cls.slug,
          role,
        });
      }
    };
    await Promise.all(Array.from({ length: CONCURRENCY }, worker));

    const table: SpecTable = {
      classes,
      specs: specs.filter((spec) => classById.has(spec.classId)),
    };
    await this.cache.set(SPECS_CACHE_KEY, table, SPECS_TTL_SECONDS);
    useSpecTable(table);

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
        `(${beyondSeed.length} beyond spirit-link, ${unreleased} unreleased), ${requests} Blizzard requests`,
    );

    return {
      classes: table.classes.length,
      specs: table.specs.length,
      beyondSeed: beyondSeed.map((spec) => `${spec.class}-${spec.slug}`),
      unreleased,
      requests,
    };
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

  /** The day's pass, for one replica; false when another holds it, or without Redis. */
  private async claim(): Promise<boolean> {
    try {
      const claimed = await this.redis.client.set(this.redis.key('job', 'specs'), '1', {
        condition: 'NX',
        expiration: { type: 'EX', value: this.refreshSeconds },
      });
      return claimed === 'OK';
    } catch (error) {
      this.logger.warn(`Specs pass not claimed: ${describeError(error)}`);
      return false;
    }
  }

  private async release(): Promise<void> {
    try {
      await this.redis.client.del(this.redis.key('job', 'specs'));
    } catch (error) {
      this.logger.warn(`Specs claim not released: ${describeError(error)}`);
    }
  }
}
