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
  /**
   * The character's guild, from its Blizzard profile, read with the list:
   * what a guild listing needs. Null when it is in none, or Blizzard did not
   * say (no profile, or the read failed).
   */
  guild: AccountGuild | null;
}

export interface AccountGuild {
  name: string;
  /** The guild's own realm, which can differ from the character's. */
  realmSlug: string;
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
 * Stores the character list only while the account is there, expiring with
 * it: a list read before a logout cannot bring the account back, and nothing
 * outlives it. An account without an expiry (written before this script) gets
 * the session's full lifetime.
 */
const SET_CHARACTERS_SCRIPT = `
local ttl = redis.call('PTTL', KEYS[1])
if ttl == -2 then return 0 end
if ttl > 0 then
  redis.call('SET', KEYS[2], ARGV[1], 'PX', ttl)
else
  redis.call('SET', KEYS[2], ARGV[1], 'EX', ARGV[2])
end
return 1`;

/**
 * `<prefix>bnet:account:<id>`, one JSON value per account (BattleTag and
 * token), living as long as a grant can (`OIDC_SESSION_MAX_SECONDS`) from the
 * latest login, and deleted on logout. The character list is apart, in
 * `<prefix>bnet:characters:<id>` with the same expiry, so a list stored by one
 * replica never overwrites a login on another, and never outlives a logout.
 * `<prefix>bnet:login:<uid>` holds the `state` a login sent to Battle.net, for
 * the interaction it belongs to, until the callback uses it.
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
    const [raw, characters] = await this.redis.client.mGet([
      this.accountKey(battleNetId),
      this.charactersKey(battleNetId),
    ]);
    if (!raw) return null;

    // An account written before the list had its own key carries it inside.
    const account = JSON.parse(raw) as Omit<BattleNetAccount, 'characters'> & {
      characters?: StoredCharacters | null;
    };

    return {
      ...account,
      characters: characters
        ? (JSON.parse(characters) as StoredCharacters)
        : (account.characters ?? null),
    };
  }

  /**
   * A login: the new token and the BattleTag, for the session's full lifetime.
   * The last character list is kept, its expiry moved with the account's.
   */
  async login(battleNetId: number, battletag: string, token: BattleNetUserToken): Promise<void> {
    // Nothing read first: a list another replica stores meanwhile is kept.
    await this.redis.client
      .multi()
      .set(this.accountKey(battleNetId), JSON.stringify({ battleNetId, battletag, token }), {
        expiration: { type: 'EX', value: this.ttlSeconds },
      })
      .expire(this.charactersKey(battleNetId), this.ttlSeconds)
      .exec();
  }

  /** Stores a fresh character list, only while the account is there, expiring with it. */
  async setCharacters(battleNetId: number, characters: StoredCharacters): Promise<void> {
    await this.redis.client.eval(SET_CHARACTERS_SCRIPT, {
      keys: [this.accountKey(battleNetId), this.charactersKey(battleNetId)],
      arguments: [JSON.stringify(characters), String(this.ttlSeconds)],
    });
  }

  /** Logout: everything about the account goes. */
  async forget(battleNetId: number): Promise<void> {
    await this.redis.client.del([this.accountKey(battleNetId), this.charactersKey(battleNetId)]);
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

  private accountKey(battleNetId: number): string {
    return this.redis.key('bnet', 'account', battleNetId);
  }

  private charactersKey(battleNetId: number): string {
    return this.redis.key('bnet', 'characters', battleNetId);
  }

  private loginKey(uid: string): string {
    return this.redis.key('bnet', 'login', uid);
  }
}
