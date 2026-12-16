import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import got, { HTTPError, type Got } from 'got';
import { DependencyHealth } from '@denipetrov/spirit-link/health';
import { RunLogger } from '@denipetrov/spirit-link/logging';

import { UpstreamProvider } from '../../common/health/upstream-provider.js';
import type { Env } from '../../config/env.schema.js';
import { forumSiteSchema, type ForumSitePayload } from './forum-category.schema.js';
import { forumPostSchema, type ForumPostPayload } from './forum-post.schema.js';

/** Health is kept per region; the forum is one site, so it has one. */
const FORUM_REGION = 'global';

/** A non-2xx answer from the forum other than "no such post", with the status preserved. */
export class ForumApiError extends Error {
  constructor(
    readonly statusCode: number,
    readonly url: string,
    options?: { cause?: unknown },
  ) {
    super(`Forum ${statusCode} for ${url}`, options);
    this.name = 'ForumApiError';
  }
}

/**
 * Reads single posts from Blizzard's forums: `GET <FORUM_BASE_URL>/posts/<id>.json`,
 * and the forum's categories: `GET <FORUM_BASE_URL>/site.json`.
 *
 * A public Discourse endpoint: no key, no token, no quota of ours to charge.
 * The forum rate-limits anonymous clients by address; a 429 is retried after
 * the `Retry-After` it carries, within the request timeout, and callers cache
 * every answer so the forum sees each post about once an hour.
 */
@Injectable()
export class ForumApi {
  private readonly logger = new RunLogger(ForumApi.name);
  private readonly client: Got;
  private readonly baseUrl: string;

  constructor(
    config: ConfigService<Env, true>,
    private readonly health: DependencyHealth<UpstreamProvider>,
  ) {
    this.baseUrl = config.get('FORUM_BASE_URL', { infer: true });
    const timeoutMs = config.get('FORUM_REQUEST_TIMEOUT_MS', { infer: true });

    this.client = got.extend({
      timeout: { request: timeoutMs },
      retry: {
        limit: config.get('FORUM_RETRY_LIMIT', { infer: true }),
        methods: ['GET'],
        statusCodes: [408, 429, 500, 502, 503, 504],
        maxRetryAfter: timeoutMs,
      },
      headers: { accept: 'application/json', 'user-agent': 'Soulseeker' },
      hooks: {
        beforeRetry: [
          (error, retryCount) => {
            this.logger.warn(
              `Retry ${retryCount} for ${error.options?.url?.toString() ?? 'the forum'}: ` +
                error.message,
            );
          },
        ],
      },
    });
  }

  /** The forum's origin, which root-relative links in a post are relative to. */
  get origin(): string {
    return new URL(this.baseUrl).origin;
  }

  /** The base every post `url` in `forum_posts` is relative to. */
  get base(): string {
    return this.baseUrl;
  }

  /**
   * One post, or null when the forum has no such post (404) or will not show
   * it (403: deleted, or moved somewhere private).
   */
  async post(id: number): Promise<ForumPostPayload | null> {
    return this.get(`${this.baseUrl}/posts/${id}.json`, forumPostSchema.parse, true);
  }

  /** The forum's categories, as its `site.json` lists them. */
  async categories(): Promise<ForumSitePayload['categories']> {
    const site = await this.get(`${this.baseUrl}/site.json`, forumSiteSchema.parse, false);
    // Never null: a 403 or 404 is a failure here.
    return site!.categories;
  }

  /**
   * One JSON document, its outcome recorded in the forum's health. With
   * `absentIsNull`, a 403 or 404 is the forum answering "not here": null.
   */
  private async get<T>(
    url: string,
    parse: (payload: unknown) => T,
    absentIsNull: boolean,
  ): Promise<T | null> {
    const startedAt = Date.now();

    try {
      const payload = await this.client.get(url).json<unknown>();
      const parsed = parse(payload);

      this.health.recordSuccess(UpstreamProvider.Forum, FORUM_REGION, Date.now() - startedAt);

      return parsed;
    } catch (error) {
      if (error instanceof HTTPError) {
        const status = error.response.statusCode;

        if (absentIsNull && (status === 403 || status === 404)) {
          // The forum answering "not here", not the forum failing.
          this.health.recordSuccess(UpstreamProvider.Forum, FORUM_REGION, Date.now() - startedAt);
          return null;
        }

        this.health.recordFailure(
          UpstreamProvider.Forum,
          FORUM_REGION,
          `HTTP ${status} for ${url}`,
          status,
        );

        throw new ForumApiError(status, url, { cause: error });
      }

      const reason = error instanceof Error ? error.message : String(error);
      this.health.recordFailure(UpstreamProvider.Forum, FORUM_REGION, `${reason} for ${url}`);

      throw error;
    }
  }
}
