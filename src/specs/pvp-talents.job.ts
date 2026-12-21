import {
  Injectable,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { RunLogger } from '@denipetrov/spirit-link/logging';

import { GameDataApi } from '../blizzard/game-data.api.js';
import { describeError } from '../common/utils/errors.js';
import { inPool } from '../common/utils/in-pool.js';
import type { Env } from '../config/env.schema.js';
import { CacheService } from '../redis/cache.service.js';
import { DailyPass } from '../redis/daily-pass.js';
import { RedisService } from '../redis/redis.service.js';
import { usePvpTalentData, type PvpTalentData } from './pvp-talents.js';

/** The talents in Redis, under the cache prefix: one value for every replica. */
export const PVP_TALENTS_CACHE_KEY = 'game:pvp-talents:v1';
/** The pass covers one thing, Blizzard's list: done is done for the day. */
const FINGERPRINT = 'talents';
/** Kept long past the daily pass that renews it. */
const TTL_SECONDS = 30 * 86_400;
const CONCURRENCY = 4;

/**
 * Keeps every PvP talent's name (every language) and icon in step with
 * Blizzard, for the ladders and character pages, so the front end asks Wowhead
 * for none of them.
 *
 * Runs as `SpecsJob` does, on its settings (`SPECS_*`): each replica takes what
 * Redis holds at start-up and hourly, and one replica a day reads Blizzard
 * (`ss:job:pvp-talents:*`). A pass of its own, so a failure here never holds
 * back the spec table. About 660 requests a day: the index, each of the 407
 * talents' records, and the icons of the 247 spells they grant (19 December 2026).
 */
@Injectable()
export class PvpTalentsJob implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new RunLogger(PvpTalentsJob.name);
  private readonly daily: DailyPass;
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
    this.daily = new DailyPass(redis, 'pvp-talents', this.logger);
  }

  onApplicationBootstrap(): void {
    // Not awaited: until the talents load, they answer their English names and no icon.
    if (this.enabled) this.schedule(0);
  }

  onApplicationShutdown(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  /** Takes what is stored, then runs a pass if this replica gets the day's claim. */
  async check(): Promise<PvpTalentData | null> {
    const stored = await this.cache.get<PvpTalentData>(PVP_TALENTS_CACHE_KEY);
    if (stored) usePvpTalentData(stored);

    const token = await this.daily.begin(FINGERPRINT);
    if (!token) return null;

    let complete = false;
    try {
      const data = await this.pass();
      complete = true;
      return data;
    } finally {
      await this.daily.end(token, complete, FINGERPRINT, this.refreshSeconds);
    }
  }

  private async pass(): Promise<PvpTalentData> {
    const index = await this.gameData.pvpTalents();
    const spells = await inPool(index, CONCURRENCY, ({ id }) => this.gameData.pvpTalentSpell(id));
    const spellIds = [...new Set(spells.filter((id): id is number => id !== null))];
    const icons = await inPool(spellIds, CONCURRENCY, (id) =>
      this.gameData.recordIcon('spell', id),
    );

    const data: PvpTalentData = {
      builtAt: new Date().toISOString(),
      talents: Object.fromEntries(
        index.map(({ id, name }, i) => [id, { name, spellId: spells[i] ?? null }]),
      ),
      icons: Object.fromEntries(
        spellIds.flatMap((id, i) => (icons[i] ? [[id, icons[i]] as const] : [])),
      ),
    };
    await this.cache.set(PVP_TALENTS_CACHE_KEY, data, TTL_SECONDS);
    usePvpTalentData(data);
    this.logger.log(
      `PvP talents: ${index.length}, ${Object.keys(data.icons).length} of ${spellIds.length} spells with an icon`,
    );

    return data;
  }

  private schedule(delayMs: number): void {
    this.timer = setTimeout(() => {
      void this.check()
        .catch((error: unknown) => {
          this.logger.warn(`PvP talents pass failed: ${describeError(error)}`);
        })
        .finally(() => {
          if (this.timer !== null) this.schedule(this.checkMs);
        });
    }, delayMs);
    // Never what keeps the process alive.
    this.timer.unref();
  }
}
