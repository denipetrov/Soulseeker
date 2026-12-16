import {
  Injectable,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { RunLogger } from '@denipetrov/spirit-link/logging';

import { createHash } from 'node:crypto';

import { GameDataApi } from '../../blizzard/game-data.api.js';
import { describeError } from '../../common/utils/errors.js';
import type { Env } from '../../config/env.schema.js';
import { BossIcons, bossIconKey, type BossIconMap } from '../../seasons/boss-icons.store.js';
import {
  PveCatalogue,
  type CatalogueRaid,
  type RaidEncounter,
} from '../../seasons/pve-catalogue.service.js';
import { originalNameOf, rereleasePrefixes } from '../../seasons/rereleases.js';
import { DailyPass } from '../../redis/daily-pass.js';
import { RedisService } from '../../redis/redis.service.js';
import {
  candidatesFor,
  chooseAchievement,
  mythicAchievements,
  needsDescriptions,
} from './boss-icons.matcher.js';

/** Bosses looked up at once: enough to finish in seconds, few enough to leave the budget alone. */
const CONCURRENCY = 4;

/** What one pass did. */
export interface BossIconsPass {
  /** Bosses in the catalogue. */
  bosses: number;
  /** Bosses with an icon after the pass. */
  withIcon: number;
  /** Bosses the pass gave an icon to. */
  found: number;
  /** Blizzard requests the pass made. */
  requests: number;
  /** False when Blizzard failed or the budget ran out: retried sooner. */
  complete: boolean;
}

/**
 * Fills `BossIcons` in Redis, so a new raid's bosses get their icons without a
 * deploy. One pass a day across every replica:
 *
 * - each replica looks at start-up, then every `BOSS_ICONS_RETRY_SECONDS` (an
 *   hour), whether a pass is due: none finished within
 *   `BOSS_ICONS_REFRESH_SECONDS` (a day) over the catalogue's present bosses
 *   (`ss:job:boss-icons:done` holds their fingerprint, so a new raid is due at
 *   once). One replica runs it, holding `ss:job:boss-icons:lock` (10 minutes,
 *   so a killed pod does not block the day);
 * - a pass that could not finish (Blizzard failed, the budget ran out) stamps
 *   nothing, keeping what it found, so the next look, within the hour, on any
 *   replica, runs it again.
 *
 * A pass reads the catalogue's raids and the stored icons, and looks up only
 * the bosses still without one:
 * 1. Blizzard's achievement index, in English (one request, ~1.3 MB);
 * 2. for each boss, its candidate "Mythic: …" achievements (`boss-icons.matcher.ts`),
 *    with their descriptions when the name alone cannot decide;
 * 3. the chosen achievement's media: the icon's URL on Blizzard's render server.
 *
 * The first pass costs ~250 requests (on 15 December 2026: 32 raids, 253
 * bosses, 227 with an icon); later ones one, plus a new raid's bosses.
 * Within a pass descriptions and icons are kept by achievement, never asked
 * twice, so the re-released raids reuse their originals'. Bosses with no Mythic achievement
 * (Blackrock Depths, a raid whose achievements Blizzard has not published yet)
 * stay without one and are looked for again each pass. Every request goes
 * through `BlizzardHttpService`, so it is charged to Soulseeker's budget.
 */
@Injectable()
export class BossIconsJob implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new RunLogger(BossIconsJob.name);
  private readonly enabled: boolean;
  private readonly refreshSeconds: number;
  private readonly checkMs: number;
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<BossIconsPass> | null = null;
  private readonly daily: DailyPass;

  constructor(
    private readonly gameData: GameDataApi,
    private readonly catalogue: PveCatalogue,
    private readonly icons: BossIcons,
    redis: RedisService,
    config: ConfigService<Env, true>,
  ) {
    this.daily = new DailyPass(redis, 'boss-icons', this.logger);
    this.enabled = config.get('BOSS_ICONS_ENABLED', { infer: true });
    this.refreshSeconds = config.get('BOSS_ICONS_REFRESH_SECONDS', { infer: true });
    this.checkMs = config.get('BOSS_ICONS_RETRY_SECONDS', { infer: true }) * 1000;
  }

  onApplicationBootstrap(): void {
    // Not awaited: the service answers while the first pass runs.
    if (this.enabled) this.schedule(0);
  }

  onApplicationShutdown(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  /**
   * A pass if one is due: none finished today over the catalogue's present
   * bosses (a raid added since makes one due at once), and no other replica
   * is running one. Null otherwise.
   */
  async runIfDue(): Promise<BossIconsPass | null> {
    let fingerprint: string;
    try {
      fingerprint = bossesFingerprint(await this.catalogue.raids());
    } catch (error) {
      this.logger.warn(`Boss icons pass not checked: no catalogue (${describeError(error)})`);
      return null;
    }

    const token = await this.daily.begin(fingerprint);
    if (!token) return null;

    let complete = false;
    try {
      const pass = await this.run();
      complete = pass.complete;
      return pass;
    } finally {
      await this.daily.end(token, complete, fingerprint, this.refreshSeconds);
    }
  }

  /** One pass now, claim or not; a pass already running on this replica is shared. */
  run(): Promise<BossIconsPass> {
    this.running ??= this.pass().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private schedule(delayMs: number): void {
    this.timer = setTimeout(() => {
      void this.runIfDue()
        .catch((error: unknown) => {
          this.logger.warn(`Boss icons pass failed: ${describeError(error)}`);
        })
        .finally(() => {
          if (this.timer !== null) this.schedule(this.checkMs);
        });
    }, delayMs);
    // Never what keeps the process alive.
    this.timer.unref();
  }

  private async pass(): Promise<BossIconsPass> {
    const startedAt = Date.now();
    let requests = 0;
    let found = 0;
    let complete = true;

    const counted = <T>(request: () => Promise<T>) => {
      requests += 1;
      return request();
    };

    let raids;
    try {
      raids = await this.catalogue.raids();
    } catch (error) {
      this.logger.warn(`Boss icons not looked for: no catalogue (${describeError(error)})`);
      return { bosses: 0, withIcon: 0, found, requests, complete: false };
    }

    const icons = await this.icons.all();
    const bosses = raids.flatMap((raid) => raid.encounters.map((boss) => ({ raid, boss })));
    const missing = bosses.filter(({ raid, boss }) => !icons[bossIconKey(raid.slug, boss.slug)]);

    if (missing.length > 0) {
      try {
        const prefixes = rereleasePrefixes(raids.map((raid) => raid.name));
        await this.lookUp(missing, prefixes, icons, counted, () => {
          found += 1;
        });
      } catch (error) {
        complete = false;
        this.logger.warn(`Boss icons pass stopped early: ${describeError(error)}`);
      }
    }

    // Written even when nothing is new, partial passes included: renews the TTL.
    // Merged over what Redis holds now, so a pass that began from a failed read
    // (no icons) and stopped early never writes fewer icons than were there.
    await this.icons.save({ ...(await this.icons.all()), ...icons });

    const pass = {
      bosses: bosses.length,
      withIcon: bosses.filter(({ raid, boss }) => icons[bossIconKey(raid.slug, boss.slug)]).length,
      found,
      requests,
      complete,
    };
    this.logger.log(
      `Boss icons: ${pass.withIcon} of ${pass.bosses} bosses (${found} new), ` +
        `${requests} Blizzard requests, ${Date.now() - startedAt} ms` +
        (complete ? '' : '; to be retried'),
    );
    return pass;
  }

  /**
   * Finds the missing bosses' icons and writes each into `icons`. A few bosses
   * at a time; the first failure stops every worker before its next boss and
   * is thrown, `icons` keeping what was found.
   */
  private async lookUp(
    missing: { raid: CatalogueRaid; boss: RaidEncounter }[],
    prefixes: readonly string[],
    icons: BossIconMap,
    counted: <T>(request: () => Promise<T>) => Promise<T>,
    onFound: () => void,
  ): Promise<void> {
    const achievements = mythicAchievements(await counted(() => this.gameData.achievements()));
    // By achievement id: a re-release asks nothing its original did.
    const descriptionsById = new Map<number, Promise<string | null>>();
    const iconUrlsById = new Map<number, Promise<string | null>>();

    const lookUpOne = async ({ raid, boss }: { raid: CatalogueRaid; boss: RaidEncounter }) => {
      // A re-release is matched under its original boss and raid names.
      const bossName = originalNameOf(boss.name, prefixes);
      const candidates = candidatesFor(bossName, achievements);
      if (candidates.length === 0) return;

      const descriptions = new Map<number, string | null>();
      if (needsDescriptions(bossName, candidates)) {
        for (const candidate of candidates) {
          descriptions.set(
            candidate.id,
            await once(descriptionsById, candidate.id, () =>
              counted(() => this.gameData.achievementDescription(candidate.id)),
            ),
          );
        }
      }

      const chosen = chooseAchievement(
        bossName,
        originalNameOf(raid.name, prefixes),
        candidates,
        (id) => descriptions.get(id),
      );
      if (!chosen) return;

      const iconUrl = await once(iconUrlsById, chosen.id, () =>
        counted(() => this.gameData.achievementIcon(chosen.id)),
      );
      if (iconUrl) {
        icons[bossIconKey(raid.slug, boss.slug)] = iconUrl;
        onFound();
      }
    };

    const queue = [...missing];
    let failure: unknown = null;
    await Promise.all(
      Array.from({ length: CONCURRENCY }, async () => {
        for (let next = queue.shift(); next && failure === null; next = queue.shift()) {
          try {
            await lookUpOne(next);
          } catch (error) {
            failure ??= error;
          }
        }
      }),
    );
    if (failure !== null) throw failure;
  }
}

/** One request per key within a pass, shared by the bosses that need it. */
function once<T>(cache: Map<number, Promise<T>>, key: number, load: () => Promise<T>) {
  let pending = cache.get(key);
  if (!pending) {
    pending = load();
    cache.set(key, pending);
  }
  return pending;
}

/** Which bosses the catalogue holds: a pass over other bosses is not today's. */
function bossesFingerprint(raids: readonly CatalogueRaid[]): string {
  const keys = raids.flatMap((raid) =>
    raid.encounters.map((boss) => bossIconKey(raid.slug, boss.slug)),
  );

  return createHash('sha256').update(keys.sort().join('\n')).digest('base64url').slice(0, 22);
}
