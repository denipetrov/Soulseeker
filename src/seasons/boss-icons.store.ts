import { Injectable } from '@nestjs/common';
import { RunLogger } from '@denipetrov/spirit-link/logging';

import { describeError } from '../common/utils/errors.js';
import { CacheService } from '../redis/cache.service.js';
import { RedisService } from '../redis/redis.service.js';

/** The icons in Redis, under the cache prefix: one value for every replica. */
export const BOSS_ICONS_CACHE_KEY = 'pve:boss-icons';
/**
 * Kept long past the daily pass that renews it: a pass that cannot run (Blizzard
 * down, the budget spent) never takes the icons away.
 */
const BOSS_ICONS_TTL_SECONDS = 30 * 86_400;

/** `<raid slug>/<boss slug>` → the icon's URL. */
export type BossIconMap = Record<string, string>;

/**
 * The raid bosses' icons, in Redis: `<raid slug>/<boss slug>` → the URL of the
 * boss's "Mythic: <boss>" achievement icon on Blizzard's render server. One
 * JSON value (~20 KB) shared by every replica, written by `BossIconsJob` and
 * read by every answer that names a boss.
 *
 * Fails open as the cache does: without Redis every boss answers
 * `iconUrl: null`.
 */
@Injectable()
export class BossIcons {
  private readonly logger = new RunLogger(BossIcons.name);

  constructor(
    private readonly cache: CacheService,
    private readonly redis: RedisService,
  ) {}

  /** Every icon found so far; empty before the first pass, or without Redis. */
  async all(): Promise<BossIconMap> {
    return (await this.cache.get<BossIconMap>(BOSS_ICONS_CACHE_KEY)) ?? {};
  }

  async save(icons: BossIconMap): Promise<void> {
    await this.cache.set(BOSS_ICONS_CACHE_KEY, icons, BOSS_ICONS_TTL_SECONDS);
  }

  /**
   * The right to run a pass, for `seconds`: one replica a day asks Blizzard,
   * the others read what it stored. False when another replica holds it, or
   * without Redis (nowhere to store icons then anyway).
   */
  async claimPass(seconds: number): Promise<boolean> {
    try {
      const claimed = await this.redis.client.set(this.redis.key('job', 'boss-icons'), '1', {
        condition: 'NX',
        expiration: { type: 'EX', value: seconds },
      });
      return claimed === 'OK';
    } catch (error) {
      this.logger.warn(`Boss icons pass not claimed: ${describeError(error)}`);
      return false;
    }
  }

  /** Gives the claim up after a pass that could not finish, so any replica may retry. */
  async releasePass(): Promise<void> {
    try {
      await this.redis.client.del(this.redis.key('job', 'boss-icons'));
    } catch (error) {
      this.logger.warn(`Boss icons claim not released: ${describeError(error)}`);
    }
  }
}

/** The map's key for one boss. */
export const bossIconKey = (raidSlug: string, bossSlug: string) => `${raidSlug}/${bossSlug}`;
