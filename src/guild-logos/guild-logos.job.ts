import { createHash } from 'node:crypto';

import {
  Injectable,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { RunLogger } from '@denipetrov/spirit-link/logging';
import sharp from 'sharp';

import type { GuildDocument } from '../characters/entities/guild.entity.js';
import { describeError } from '../common/utils/errors.js';
import { inPool } from '../common/utils/in-pool.js';
import type { Env } from '../config/env.schema.js';
import { Collections } from '../database/collections.js';
import { MongoService } from '../database/mongo.service.js';
import { DailyPass } from '../redis/daily-pass.js';
import { RedisService } from '../redis/redis.service.js';
import { GuildLogos, type GuildLogoMap } from './guild-logos.store.js';

/** The longest side of a copy: sharp at twice the size of a small icon. */
const GUILD_LOGO_SIZE = 128;
/** Few at once: one image can take ~70 MB while it is decoded, and the pod has 384 MB. */
const CONCURRENCY = 2;
const TIMEOUT_MS = 15_000;
const MAX_BYTES = 10 * 1024 * 1024;
const MAX_PIXELS = 4096 * 4096;
const FORMATS = new Set(['png', 'jpeg', 'webp', 'gif']);

// Nothing is read twice, so libvips' cache would only hold memory.
sharp.cache(false);
sharp.concurrency(1);

export interface GuildLogosPass {
  logos: number;
  /** Copied small. */
  stored: number;
  /** Not at the address their host was said to have them. */
  missing: number;
  /** Not read now; their last copy, or the original, stays. */
  failed: number;
}

/**
 * Copies every guild logo Rankwarden names into Redis as a small WebP. One
 * pass a day across every replica, as the other daily jobs (`DailyPass`), and
 * at the next hourly look once a guild has a logo not seen before: the pass's
 * fingerprint is the list of addresses.
 *
 * - The addresses are `guilds.logo`, distinct: most guilds share their
 *   faction's crest, so ~10,800 guilds had 56 on 19 December 2026.
 * - Only hosts in `GUILD_LOGO_HOSTS` are asked, redirects are not followed,
 *   and an image over 10 MB or 4096×4096 is left alone.
 * - 403, 404 and 410 mean the logo is not there: answered null from then on,
 *   and looked for again by the next pass. Anything else is a failure: the last
 *   copy stays, and the pass is run again within the hour.
 * - A copy's id is the hash of its bytes, so its address never changes
 *   meaning and browsers keep it for good.
 */
@Injectable()
export class GuildLogosJob implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new RunLogger(GuildLogosJob.name);
  private readonly daily: DailyPass;
  private readonly enabled: boolean;
  private readonly refreshSeconds: number;
  private readonly checkMs: number;
  private readonly hosts: string[];
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly mongo: MongoService,
    private readonly logos: GuildLogos,
    redis: RedisService,
    config: ConfigService<Env, true>,
  ) {
    this.enabled = config.get('GUILD_LOGOS_ENABLED', { infer: true });
    this.refreshSeconds = config.get('GUILD_LOGOS_REFRESH_SECONDS', { infer: true });
    this.checkMs = config.get('GUILD_LOGOS_RETRY_SECONDS', { infer: true }) * 1000;
    this.hosts = config.get('GUILD_LOGO_HOSTS', { infer: true });
    this.daily = new DailyPass(redis, 'guild-logos', this.logger);
  }

  onApplicationBootstrap(): void {
    // Not awaited: until a pass ends, the original logos are answered.
    if (this.enabled) this.schedule(0);
  }

  onApplicationShutdown(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  /** A pass if one is due and no other replica runs it; null otherwise. */
  async runIfDue(): Promise<GuildLogosPass | null> {
    const sources = await this.sources();
    const fingerprint = createHash('sha256').update(sources.join('\n')).digest('base64url');
    const token = await this.daily.begin(fingerprint);
    if (!token) return null;

    let complete = false;
    try {
      const pass = await this.pass(sources);
      complete = pass.failed === 0;
      return pass;
    } finally {
      await this.daily.end(token, complete, fingerprint, this.refreshSeconds);
    }
  }

  private async sources(): Promise<string[]> {
    const logos = await this.mongo
      .collection<GuildDocument>(Collections.Guilds)
      .distinct('logo', { logo: { $type: 'string' } });

    return logos.filter((logo): logo is string => logo !== null && this.isLogoHost(logo)).sort();
  }

  private isLogoHost(source: string): boolean {
    if (!URL.canParse(source)) return false;
    const { protocol, hostname } = new URL(source);

    return (
      (protocol === 'https:' || protocol === 'http:') &&
      this.hosts.some((host) => hostname === host || hostname.endsWith(`.${host}`))
    );
  }

  private async pass(sources: readonly string[]): Promise<GuildLogosPass> {
    const before = await this.logos.map();
    const map: GuildLogoMap = {};
    let failed = 0;

    await inPool(sources, CONCURRENCY, async (source) => {
      try {
        const image = await this.read(source);
        if (!image) {
          map[source] = null;
          return;
        }
        const id = createHash('sha256').update(image).digest('hex').slice(0, 32);
        await this.logos.saveImage(id, image);
        map[source] = id;
      } catch (error) {
        failed += 1;
        if (before[source] !== undefined) map[source] = before[source];
        this.logger.warn(`Guild logo ${source} not read: ${describeError(error)}`);
      }
    });
    await this.logos.save(map);

    const ids = Object.values(map);
    const pass = {
      logos: sources.length,
      stored: ids.filter((id) => id !== null).length,
      missing: ids.filter((id) => id === null).length,
      failed,
    };
    this.logger.log(
      `Guild logos: ${pass.stored} of ${pass.logos} stored, ${pass.missing} missing, ${failed} failed`,
    );

    return pass;
  }

  /** The logo made small; null when its host does not have it. */
  private async read(source: string): Promise<Buffer | null> {
    const response = await fetch(source, {
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if ([403, 404, 410].includes(response.status)) {
      await response.body?.cancel();
      return null;
    }
    if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`);

    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > MAX_BYTES) throw new Error(`over ${MAX_BYTES} bytes`);
      chunks.push(chunk);
    }

    const image = sharp(Buffer.concat(chunks), { limitInputPixels: MAX_PIXELS });
    const { format } = await image.metadata();
    if (!FORMATS.has(format)) throw new Error(`a ${format} image`);

    return image
      .resize(GUILD_LOGO_SIZE, GUILD_LOGO_SIZE, { fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 85 })
      .toBuffer();
  }

  private schedule(delayMs: number): void {
    this.timer = setTimeout(() => {
      void this.runIfDue()
        .catch((error: unknown) => {
          this.logger.warn(`Guild logos pass failed: ${describeError(error)}`);
        })
        .finally(() => {
          if (this.timer !== null) this.schedule(this.checkMs);
        });
    }, delayMs);
    // Never what keeps the process alive.
    this.timer.unref();
  }
}
