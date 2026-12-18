import type { RunLogger } from '@denipetrov/spirit-link/logging';
import { errors } from 'oidc-provider';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { BattleNetAccounts } from '../src/auth/bnet/bnet-accounts.store.js';
import { redisAdapterFactory } from '../src/auth/oidc/oidc-redis.adapter.js';
import { CacheService } from '../src/redis/cache.service.js';
import { DAILY_PASS_LOCK_SECONDS, DailyPass } from '../src/redis/daily-pass.js';
import { RedisService } from '../src/redis/redis.service.js';
import { SharedFlight } from '../src/redis/shared-flight.service.js';
import { bootTestApp, resetRedis, type TestApp } from './support/app.js';

/** What two replicas sharing one Redis must agree on. */
let app: TestApp;

const redis = () => app.app.get(RedisService);
const logger = () => ({ warn: vi.fn(), log: vi.fn(), debug: vi.fn() }) as unknown as RunLogger;

beforeAll(async () => {
  app = await bootTestApp();
});

afterAll(async () => {
  await resetRedis(app);
  await app?.close();
});

beforeEach(async () => {
  await resetRedis(app);
});

describe('DailyPass', () => {
  it('lets one replica run a pass, and none again until the fingerprint changes', async () => {
    const first = new DailyPass(redis(), 'test', logger());
    const second = new DailyPass(redis(), 'test', logger());

    const token = await first.begin('a');
    expect(token).not.toBeNull();
    // Running elsewhere: the other replica waits.
    expect(await second.begin('a')).toBeNull();
    const ttl = await redis().client.ttl(redis().key('job', 'test', 'lock'));
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(DAILY_PASS_LOCK_SECONDS);

    await first.end(token!, true, 'a', 3600);
    expect(await redis().client.exists(redis().key('job', 'test', 'lock'))).toBe(0);
    expect(await second.begin('a')).toBeNull();
    // A new raid: due at once.
    expect(await second.begin('b')).not.toBeNull();
  });

  it('stamps nothing for a failed pass, and frees the lock for a retry', async () => {
    const pass = new DailyPass(redis(), 'test', logger());

    const token = await pass.begin('a');
    await pass.end(token!, false, 'a', 3600);

    expect(await redis().client.exists(redis().key('job', 'test', 'done'))).toBe(0);
    expect(await pass.begin('a')).not.toBeNull();
  });

  it('never releases a lock another replica holds', async () => {
    const pass = new DailyPass(redis(), 'test', logger());
    // A replica that was killed mid-pass: its lock expires on its own.
    await redis().client.set(redis().key('job', 'test', 'lock'), 'someone-else', {
      expiration: { type: 'EX', value: 60 },
    });

    expect(await pass.begin('a')).toBeNull();
    await pass.end('mine', false, 'a', 3600);
    expect(await redis().client.get(redis().key('job', 'test', 'lock'))).toBe('someone-else');
  });
});

describe('SharedFlight', () => {
  it('remembers a load that found nothing, briefly, so the next caller does not load again', async () => {
    const flights = app.app.get(SharedFlight);
    const load = vi.fn(async () => null);
    const peek = async () => null;

    expect(await flights.run('test:missing', load, peek)).toEqual({ value: null, loaded: true });
    expect(await flights.run('test:missing', load, peek)).toEqual({ value: null, loaded: false });
    expect(load).toHaveBeenCalledTimes(1);

    const ttl = await redis().client.pTTL(redis().key('flight-none', 'test:missing'));
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(10_000);
  });
});

describe('OIDC Redis adapter', () => {
  it('consumes a refresh token once: the second replica gets invalid_grant', async () => {
    const Adapter = redisAdapterFactory(redis().client, app.redisPrefix);
    const tokens = new Adapter('RefreshToken');
    await tokens.upsert('rt1', { grantId: 'g1', kind: 'RefreshToken' }, 60);

    await tokens.consume('rt1');
    expect((await tokens.find('rt1'))?.consumed).toBeTruthy();
    await expect(tokens.consume('rt1')).rejects.toBeInstanceOf(errors.InvalidGrant);

    // The marker goes with its token.
    await tokens.destroy('rt1');
    expect(await tokens.find('rt1')).toBeUndefined();
    expect(await redis().client.exists(`${app.redisPrefix}oidc:RefreshToken:rt1:consumed`)).toBe(0);
  });
});

describe('BattleNetAccounts', () => {
  const token = { accessToken: 'bnet-token', expiresAt: Date.now() + 3_600_000 };
  const characters = {
    characters: [
      {
        region: 'eu' as const,
        id: 1,
        realm: 'draenor',
        realmName: 'Draenor',
        name: 'Alt',
        level: 80,
        class: 'mage',
        race: 'human',
        gender: 'female' as const,
        faction: 'alliance' as const,
        guild: { name: 'Example Guild', realmSlug: 'draenor' },
      },
    ],
    fetchedAt: '2026-12-16T00:00:00.000Z',
  };

  it('keeps the character list across a login on another replica', async () => {
    const accounts = app.app.get(BattleNetAccounts);
    await accounts.login(7, 'Player#1234', token);
    await accounts.setCharacters(7, characters);

    await accounts.login(7, 'Player#1234', { ...token, accessToken: 'newer' });

    const account = await accounts.find(7);
    expect(account?.token.accessToken).toBe('newer');
    expect(account?.characters).toEqual(characters);
  });

  it('does not bring an account back with a list read before its logout', async () => {
    const accounts = app.app.get(BattleNetAccounts);
    await accounts.login(8, 'Player#5678', token);
    await accounts.forget(8);

    await accounts.setCharacters(8, characters);

    expect(await accounts.find(8)).toBeNull();
    expect(await redis().client.exists(redis().key('bnet', 'characters', '8'))).toBe(0);
  });
});

describe('CacheService.deleteIf', () => {
  it('deletes only the value that went bad, not one stored since', async () => {
    const cache = app.app.get(CacheService);
    await cache.set('test:token', 'newer', 60);

    await cache.deleteIf('test:token', 'older');
    expect(await cache.get('test:token')).toBe('newer');

    await cache.deleteIf('test:token', 'newer');
    expect(await cache.get('test:token')).toBeNull();
  });
});
