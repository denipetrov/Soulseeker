import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import type { Env } from '../../config/env.schema.js';
import { RedisService } from '../../redis/redis.service.js';
import type { BattleNetUserToken } from './bnet-oauth.client.js';

/** One of the logged-in user's WoW characters, as `GET /me/characters` answers it. */
export interface AccountCharacter {
  region: 'us' | 'eu' | 'kr' | 'tw';
  /** Blizzard's character id, unique within its region. */
  id: number;
  realm: string;
  realmName: string;
  name: string;
  level: number;
  class: string | null;
  race: string | null;
  gender: 'male' | 'female' | null;
  faction: 'alliance' | 'horde' | null;
}

export interface StoredCharacters {
  characters: AccountCharacter[];
  /** ISO 8601: when Blizzard was last read. */
  fetchedAt: string;
}

/**
 * What this service keeps about a logged-in Battle.net account, in Redis only:
 * the BattleTag, the user's Blizzard access token, and the last character
 * list read with it.
 */
export interface BattleNetAccount {
  battleNetId: number;
  battletag: string;
  token: BattleNetUserToken;
  characters: StoredCharacters | null;
}

/** How long the browser has to come back from Battle.net: the interaction's own lifetime. */
const LOGIN_STATE_SECONDS = 3600;

/**
 * `<prefix>bnet:account:<id>`, one JSON value per account, living as long as
 * a grant can (`OIDC_SESSION_MAX_SECONDS`) from the latest login, and deleted
 * on logout. `<prefix>bnet:login:<uid>` holds the `state` a login sent to
 * Battle.net, for the interaction it belongs to, until the callback uses it.
 */
@Injectable()
export class BattleNetAccounts {
  private readonly ttlSeconds: number;

  constructor(
    private readonly redis: RedisService,
    config: ConfigService<Env, true>,
  ) {
    this.ttlSeconds = config.get('OIDC_SESSION_MAX_SECONDS', { infer: true });
  }

  async find(battleNetId: number): Promise<BattleNetAccount | null> {
    const raw = await this.redis.client.get(this.accountKey(battleNetId));

    return raw ? (JSON.parse(raw) as BattleNetAccount) : null;
  }

  /** A login: the new token, the BattleTag; the last character list is kept. */
  async login(battleNetId: number, battletag: string, token: BattleNetUserToken): Promise<void> {
    const previous = await this.find(battleNetId);
    await this.write({ battleNetId, battletag, token, characters: previous?.characters ?? null });
  }

  /** Stores a fresh character list, keeping the account's expiry where it is. */
  async setCharacters(battleNetId: number, characters: StoredCharacters): Promise<void> {
    const account = await this.find(battleNetId);
    if (!account) return;

    await this.redis.client.set(
      this.accountKey(battleNetId),
      JSON.stringify({ ...account, characters }),
      { expiration: 'KEEPTTL' },
    );
  }

  /** Logout: everything about the account goes. */
  async forget(battleNetId: number): Promise<void> {
    await this.redis.client.del(this.accountKey(battleNetId));
  }

  async saveLoginState(uid: string, nonce: string): Promise<void> {
    await this.redis.client.set(this.loginKey(uid), nonce, {
      expiration: { type: 'EX', value: LOGIN_STATE_SECONDS },
    });
  }

  /** The nonce a login sent for this interaction, at most once. */
  async takeLoginState(uid: string): Promise<string | null> {
    return this.redis.client.getDel(this.loginKey(uid));
  }

  private async write(account: BattleNetAccount): Promise<void> {
    await this.redis.client.set(this.accountKey(account.battleNetId), JSON.stringify(account), {
      expiration: { type: 'EX', value: this.ttlSeconds },
    });
  }

  private accountKey(battleNetId: number): string {
    return this.redis.key('bnet', 'account', battleNetId);
  }

  private loginKey(uid: string): string {
    return this.redis.key('bnet', 'login', uid);
  }
}
