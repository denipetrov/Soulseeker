import { Injectable } from '@nestjs/common';

import { CacheService } from '../redis/cache.service.js';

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
  constructor(private readonly cache: CacheService) {}

  /** Every icon found so far; empty before the first pass, or without Redis. */
  async all(): Promise<BossIconMap> {
    return (await this.cache.get<BossIconMap>(BOSS_ICONS_CACHE_KEY)) ?? {};
  }

  async save(icons: BossIconMap): Promise<void> {
    await this.cache.set(BOSS_ICONS_CACHE_KEY, icons, BOSS_ICONS_TTL_SECONDS);
  }
}

/** The map's key for one boss. */
export const bossIconKey = (raidSlug: string, bossSlug: string) => `${raidSlug}/${bossSlug}`;
