import { errors, type Adapter, type AdapterPayload } from 'oidc-provider';

import type { RedisClient } from '../../redis/redis.service.js';

/** Models whose tokens are revoked together when their grant is. */
const GRANTABLE = new Set([
  'AccessToken',
  'AuthorizationCode',
  'RefreshToken',
  'DeviceCode',
  'BackchannelAuthenticationRequest',
]);

/**
 * Marks a token consumed, once: the marker is set only if none is there, with
 * the token's own expiry. 1 for the caller that consumed it, 0 when it already
 * was, -1 when the token is gone.
 */
const CONSUME_SCRIPT = `
local ttl = redis.call('PTTL', KEYS[1])
if ttl == -2 then return -1 end
local set
if ttl > 0 then
  set = redis.call('SET', KEYS[2], ARGV[1], 'NX', 'PX', ttl)
else
  set = redis.call('SET', KEYS[2], ARGV[1], 'NX')
end
if set then return 1 end
return 0`;

/**
 * oidc-provider's storage on Redis: grants, refresh tokens, sessions and
 * interactions, under `<prefix>oidc:`.
 *
 * In Redis rather than memory because there is more than one replica: a
 * refresh token issued by one must be redeemable at another, and a grant
 * revoked on one must be revoked on all. Every entry carries the TTL the
 * provider gives it, so nothing outlives its token.
 *
 * Shaped after the reference adapter in oidc-provider's examples, on
 * node-redis. Payloads are JSON strings.
 *
 * `consume` is atomic across replicas: a `<key>:consumed` marker set only if
 * absent, read back by `find` as the payload's `consumed`. The provider checks
 * `consumed` and then consumes, so the same refresh token (or code) presented
 * on two replicas at once passed both checks; now the second consume fails with
 * `invalid_grant`, and only one new token is issued. The grant is not revoked
 * for that: two tabs refreshing at the same moment is not a stolen token.
 */
export function redisAdapterFactory(
  client: RedisClient,
  prefix: string,
): new (name: string) => Adapter {
  const grantKey = (grantId: string) => `${prefix}oidc:grant:${grantId}`;
  const userCodeKey = (userCode: string) => `${prefix}oidc:userCode:${userCode}`;
  const uidKey = (uid: string) => `${prefix}oidc:uid:${uid}`;
  const consumedKey = (key: string) => `${key}:consumed`;

  return class RedisAdapter implements Adapter {
    constructor(private readonly name: string) {}

    private key(id: string): string {
      return `${prefix}oidc:${this.name}:${id}`;
    }

    async upsert(id: string, payload: AdapterPayload, expiresIn: number): Promise<void> {
      const key = this.key(id);
      const expiration =
        expiresIn > 0 ? { expiration: { type: 'EX' as const, value: expiresIn } } : {};
      const multi = client.multi();

      multi.set(key, JSON.stringify(payload), expiration);

      if (GRANTABLE.has(this.name) && payload.grantId) {
        // The grant's index lists every token issued under it, so a revocation
        // finds them all. It lives as long as its longest-lived token.
        // In the same MULTI, so no concurrent upsert can shorten it: NX gives a
        // new index its first expiry, GT only ever lengthens it.
        const index = grantKey(payload.grantId);
        multi.rPush(index, key);
        if (expiresIn > 0) {
          multi.expire(index, expiresIn, 'NX');
          multi.expire(index, expiresIn, 'GT');
        }
      }

      if (payload.userCode) multi.set(userCodeKey(payload.userCode), id, expiration);
      if (payload.uid) multi.set(uidKey(payload.uid), id, expiration);

      await multi.exec();
    }

    async find(id: string): Promise<AdapterPayload | undefined> {
      const key = this.key(id);
      const [raw, consumed] = await client.mGet([key, consumedKey(key)]);
      if (!raw) return undefined;

      const payload = JSON.parse(raw) as AdapterPayload;
      if (consumed) payload.consumed = Number(consumed);

      return payload;
    }

    async findByUserCode(userCode: string): Promise<AdapterPayload | undefined> {
      const id = await client.get(userCodeKey(userCode));

      return id ? this.find(id) : undefined;
    }

    async findByUid(uid: string): Promise<AdapterPayload | undefined> {
      const id = await client.get(uidKey(uid));

      return id ? this.find(id) : undefined;
    }

    async consume(id: string): Promise<void> {
      const key = this.key(id);
      const outcome = Number(
        await client.eval(CONSUME_SCRIPT, {
          keys: [key, consumedKey(key)],
          arguments: [String(Math.floor(Date.now() / 1000))],
        }),
      );

      // Another replica consumed it between the provider's check and this call.
      if (outcome === 0) throw new errors.InvalidGrant('grant already used');
    }

    async destroy(id: string): Promise<void> {
      const key = this.key(id);
      await client.del([key, consumedKey(key)]);
    }

    async revokeByGrantId(grantId: string): Promise<void> {
      const index = grantKey(grantId);
      const keys = await client.lRange(index, 0, -1);

      await client.del([...keys, ...keys.map(consumedKey), index]);
    }
  };
}
