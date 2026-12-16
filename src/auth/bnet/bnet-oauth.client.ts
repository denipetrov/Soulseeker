import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import got, { type Got } from 'got';
import { z } from 'zod';

import type { Env } from '../../config/env.schema.js';

/** What Battle.net is asked for: who the user is, and their WoW characters. */
export const BNET_SCOPE = 'openid wow.profile';

const tokenResponseSchema = z.object({
  access_token: z.string().min(1),
  /** Seconds; Blizzard issues 24 h user tokens and no refresh token. */
  expires_in: z.number().int().positive(),
});

const userInfoSchema = z.object({
  id: z.number().int().positive(),
  battletag: z.string().min(1),
});

export interface BattleNetUserToken {
  accessToken: string;
  /** Epoch milliseconds. */
  expiresAt: number;
}

export type BattleNetUser = z.infer<typeof userInfoSchema>;

/**
 * Battle.net's OAuth endpoints for the user login, with this service's own
 * Blizzard client: the same id and secret as its client-credentials token. The
 * authorization code is exchanged with HTTP Basic auth, as Blizzard asks.
 * Every call throws on failure: the login controller turns that into an OAuth
 * error for the front end.
 */
@Injectable()
export class BattleNetOAuthClient {
  private readonly http: Got;
  private readonly baseUrl: string;
  private readonly clientId: string;
  private readonly clientSecret: string;
  private readonly redirectUri: string;

  constructor(config: ConfigService<Env, true>) {
    this.baseUrl = config.get('BNET_OAUTH_BASE_URL', { infer: true });
    this.clientId = config.get('BLIZZARD_CLIENT_ID', { infer: true });
    this.clientSecret = config.get('BLIZZARD_CLIENT_SECRET', { infer: true });
    this.redirectUri = config.get('BNET_REDIRECT_URI', { infer: true });
    this.http = got.extend({
      timeout: { request: config.get('BLIZZARD_REQUEST_TIMEOUT_MS', { infer: true }) },
      retry: { limit: 0 },
      headers: { accept: 'application/json' },
    });
  }

  /** Where the browser is sent to log in. `state` comes back on the callback. */
  authorizeUrl(state: string): string {
    const url = new URL(`${this.baseUrl}/authorize`);
    url.search = new URLSearchParams({
      client_id: this.clientId,
      response_type: 'code',
      scope: BNET_SCOPE,
      redirect_uri: this.redirectUri,
      state,
    }).toString();

    return url.toString();
  }

  async exchangeCode(code: string): Promise<BattleNetUserToken> {
    const startedAt = Date.now();
    const body = await this.http
      .post(`${this.baseUrl}/token`, {
        username: this.clientId,
        password: this.clientSecret,
        form: { grant_type: 'authorization_code', code, redirect_uri: this.redirectUri },
      })
      .json<unknown>();
    const token = tokenResponseSchema.parse(body);

    return {
      accessToken: token.access_token,
      expiresAt: startedAt + token.expires_in * 1000,
    };
  }

  async userInfo(accessToken: string): Promise<BattleNetUser> {
    const body = await this.http
      .get(`${this.baseUrl}/userinfo`, { headers: { authorization: `Bearer ${accessToken}` } })
      .json<unknown>();

    return userInfoSchema.parse(body);
  }
}
