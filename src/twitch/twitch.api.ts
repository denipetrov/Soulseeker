import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import got, { HTTPError, type Got } from 'got';
import type { z } from 'zod';
import { DependencyHealth } from '@denipetrov/spirit-link/health';
import { RunLogger } from '@denipetrov/spirit-link/logging';

import { UpstreamProvider } from '../common/health/upstream-provider.js';
import { SingleFlight } from '../common/utils/single-flight.js';
import type { Env } from '../config/env.schema.js';
import { CacheService } from '../redis/cache.service.js';
import {
  twitchStreamsPageSchema,
  twitchTokenSchema,
  twitchUsersPageSchema,
  type TwitchStreamPayload,
  type TwitchUserPayload,
} from './twitch.schemas.js';

/** Health is kept per region; Twitch is one service, so it has one. */
const TWITCH_REGION = 'global';
const TOKEN_KEY = 'twitch:app-token';
/** A token is dropped this long before Twitch would expire it. */
const TOKEN_MARGIN_SECONDS = 3_600;
/** Helix takes at most 100 ids or logins per request. */
export const HELIX_MAX_IDS = 100;

/** A non-2xx answer from Twitch, with the status preserved. */
export class TwitchApiError extends Error {
  constructor(
    readonly statusCode: number,
    readonly url: string,
    options?: { cause?: unknown },
  ) {
    super(`Twitch ${statusCode} for ${url}`, options);
    this.name = 'TwitchApiError';
  }
}

/**
 * Twitch's Helix API with an app access token (client credentials grant).
 *
 * The token is kept in Redis, shared by every replica, until an hour before
 * it expires (app tokens live about two months). A 401 means Twitch revoked
 * it early: the token is dropped and the request made once more with a new
 * one. Helix allows 800 requests a minute per app; callers cache every
 * answer, so a busy minute costs a handful.
 */
@Injectable()
export class TwitchApi {
  private readonly logger = new RunLogger(TwitchApi.name);
  private readonly client: Got;
  private readonly baseUrl: string;
  private readonly authUrl: string;
  private readonly clientId: string;
  private readonly clientSecret: string;
  private readonly tokens = new SingleFlight();

  constructor(
    config: ConfigService<Env, true>,
    private readonly health: DependencyHealth<UpstreamProvider>,
    private readonly cache: CacheService,
  ) {
    this.baseUrl = config.get('TWITCH_API_BASE_URL', { infer: true });
    this.authUrl = config.get('TWITCH_AUTH_URL', { infer: true });
    this.clientId = config.get('TWITCH_CLIENT_ID', { infer: true });
    this.clientSecret = config.get('TWITCH_CLIENT_SECRET', { infer: true });
    const timeoutMs = config.get('TWITCH_REQUEST_TIMEOUT_MS', { infer: true });

    this.client = got.extend({
      timeout: { request: timeoutMs },
      retry: {
        limit: config.get('TWITCH_RETRY_LIMIT', { infer: true }),
        methods: ['GET', 'POST'],
        statusCodes: [408, 429, 500, 502, 503, 504],
        maxRetryAfter: timeoutMs,
      },
      headers: { accept: 'application/json' },
      hooks: {
        beforeRetry: [
          (error, retryCount) => {
            this.logger.warn(
              `Retry ${retryCount} for ${error.options?.url?.toString() ?? 'Twitch'}: ` +
                this.health.redact(error.message),
            );
          },
        ],
      },
    });
  }

  /**
   * Live streams, most viewers first: of one game in one language, or of the
   * given logins in any game. At most 100.
   */
  async streams(
    filter: { gameId: string; language: string; first: number } | { userLogins: string[] },
  ): Promise<TwitchStreamPayload[]> {
    const params = new URLSearchParams({ type: 'live' });

    if ('userLogins' in filter) {
      if (filter.userLogins.length === 0) return [];
      for (const login of filter.userLogins.slice(0, HELIX_MAX_IDS)) {
        params.append('user_login', login);
      }
      params.set('first', String(HELIX_MAX_IDS));
    } else {
      params.set('game_id', filter.gameId);
      params.set('language', filter.language);
      params.set('first', String(Math.min(filter.first, HELIX_MAX_IDS)));
    }

    const { data } = await this.get('streams', params, twitchStreamsPageSchema);

    return [...data].sort((a, b) => b.viewer_count - a.viewer_count);
  }

  /** Users by id, for their profile pictures. At most 100. */
  async users(ids: string[]): Promise<TwitchUserPayload[]> {
    if (ids.length === 0) return [];

    const params = new URLSearchParams();
    for (const id of ids.slice(0, HELIX_MAX_IDS)) params.append('id', id);

    return (await this.get('users', params, twitchUsersPageSchema)).data;
  }

  private async get<S extends z.ZodType>(
    path: string,
    params: URLSearchParams,
    schema: S,
  ): Promise<z.infer<S>> {
    const url = `${this.baseUrl}/${path}`;
    const startedAt = Date.now();

    try {
      let payload: unknown;
      const token = await this.token();
      try {
        payload = await this.request(url, params, token);
      } catch (error) {
        if (!(error instanceof HTTPError) || error.response.statusCode !== 401) throw error;

        // Revoked or expired early: once more with a new token. Only the token
        // that failed goes; one another replica already replaced it with stays.
        await this.cache.deleteIf(TOKEN_KEY, token);
        payload = await this.request(url, params, await this.token());
      }

      const parsed = schema.parse(payload);
      this.health.recordSuccess(UpstreamProvider.Twitch, TWITCH_REGION, Date.now() - startedAt);

      return parsed;
    } catch (error) {
      throw this.failure(error, url);
    }
  }

  private request(url: string, searchParams: URLSearchParams, token: string): Promise<unknown> {
    return this.client
      .get(url, {
        searchParams,
        headers: { 'client-id': this.clientId, authorization: `Bearer ${token}` },
      })
      .json<unknown>();
  }

  /** The app token from Redis, or a new one from Twitch, stored for every replica. */
  private async token(): Promise<string> {
    const cached = await this.cache.get<string>(TOKEN_KEY);
    if (cached) return cached;

    return this.tokens.run(TOKEN_KEY, async () => {
      const payload = await this.client
        .post(this.authUrl, {
          form: {
            client_id: this.clientId,
            client_secret: this.clientSecret,
            grant_type: 'client_credentials',
          },
        })
        .json<unknown>();
      const { access_token, expires_in } = twitchTokenSchema.parse(payload);

      await this.cache.set(
        TOKEN_KEY,
        access_token,
        Math.max(60, expires_in - TOKEN_MARGIN_SECONDS),
      );

      return access_token;
    });
  }

  /** Records the failure and answers the error to throw. */
  private failure(error: unknown, url: string): Error {
    if (error instanceof HTTPError) {
      const status = error.response.statusCode;
      const failedUrl = error.options.url?.toString().split('?')[0] ?? url;
      this.health.recordFailure(
        UpstreamProvider.Twitch,
        TWITCH_REGION,
        `HTTP ${status} for ${failedUrl}`,
        status,
      );

      return new TwitchApiError(status, failedUrl, { cause: error });
    }

    const reason = this.health.redact(error instanceof Error ? error.message : String(error));
    this.health.recordFailure(UpstreamProvider.Twitch, TWITCH_REGION, `${reason} for ${url}`);

    return error instanceof Error ? error : new Error(reason);
  }
}
