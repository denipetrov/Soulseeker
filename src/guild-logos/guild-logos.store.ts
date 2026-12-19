import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import type { Env } from '../config/env.schema.js';
import { CacheService } from '../redis/cache.service.js';

/** Source URL → the copy's id, or null for a logo its host does not have. */
const GUILD_LOGOS_CACHE_KEY = 'guild-logos:v1';
const imageCacheKey = (id: string) => `guild-logo:${id}`;
/** Kept long past the daily pass that renews both. */
const TTL_SECONDS = 30 * 86_400;

/** Where the copies are served, public: an `<img>` carries no token. */
export const GUILD_LOGOS_PATH = 'guild-logos';

export type GuildLogoMap = Record<string, string | null>;

/** A guild's logo as an answer gives it: the URL to show, or null for none. */
export type LogoUrlOf = (source: string | null | undefined) => string | null;

/**
 * Small copies of the guild logos, in Redis, filled by `GuildLogosJob` and
 * served by `GET /guild-logos/:file`.
 *
 * Raider.io's originals are up to 2.4 MB, shown as small icons, and it names
 * some it answers 403 for. An answer gives the copy's URL, null for a missing
 * logo, and the original for one no pass has seen yet (or without Redis).
 */
@Injectable()
export class GuildLogos {
  private readonly baseUrl: string;

  constructor(
    private readonly cache: CacheService,
    config: ConfigService<Env, true>,
  ) {
    // The issuer is this service's public address plus `/oidc`.
    const origin = config.get('OIDC_ISSUER', { infer: true }).replace(/\/oidc$/, '');
    this.baseUrl = `${origin}/${GUILD_LOGOS_PATH}`;
  }

  async map(): Promise<GuildLogoMap> {
    return (await this.cache.get<GuildLogoMap>(GUILD_LOGOS_CACHE_KEY)) ?? {};
  }

  /** Reads the copies once, for every guild of an answer. */
  async urls(): Promise<LogoUrlOf> {
    const known = await this.map();

    return (source) => {
      if (!source) return null;
      const id = known[source];
      if (id === undefined) return source;

      return id === null ? null : `${this.baseUrl}/${id}.webp`;
    };
  }

  async save(map: GuildLogoMap): Promise<void> {
    await this.cache.set(GUILD_LOGOS_CACHE_KEY, map, TTL_SECONDS);
  }

  async image(id: string): Promise<Buffer | null> {
    const stored = await this.cache.get<string>(imageCacheKey(id));

    return stored ? Buffer.from(stored, 'base64') : null;
  }

  async saveImage(id: string, image: Buffer): Promise<void> {
    await this.cache.set(imageCacheKey(id), image.toString('base64'), TTL_SECONDS);
  }
}
