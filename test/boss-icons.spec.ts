import type { Db } from 'mongodb';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { BossIconsJob } from '../src/pve/boss-icons/boss-icons.job.js';
import { BOSS_ICONS_CACHE_KEY } from '../src/seasons/boss-icons.store.js';
import { RAIDS_CACHE_KEY } from '../src/seasons/pve-catalogue.service.js';
import { CacheService } from '../src/redis/cache.service.js';
import { RedisService } from '../src/redis/redis.service.js';
import {
  anonymousTokens,
  bootTestApp,
  resetRedis,
  type Json,
  type TestApp,
} from './support/app.js';
import { openTestDatabase } from './support/database.js';
import type { Route } from './support/fake-upstream.js';

let app: TestApp;
let db: Db;
let drop: () => Promise<void>;
let token: string;

const iconUrl = (fileId: number) => `https://render.worldofwarcraft.com/us/icons/56/${fileId}.jpg`;

/** Blizzard's achievements as it names them, each with its description and icon file id. */
const ACHIEVEMENTS = [
  {
    id: 14359,
    name: "Mythic: Artificer Xy'mox",
    description: "Defeat Artificer Xy'mox in Castle Nathria on Mythic difficulty.",
    icon: 3614360,
  },
  {
    id: 15481,
    name: "Mythic: Artificer Xy'mox",
    description: "Defeat Artificer Xy'mox in the Sepulcher of the First Ones on Mythic difficulty.",
    icon: 4254076,
  },
  {
    id: 14360,
    name: 'Mythic: Sludgefist',
    description: 'Defeat Sludgefist in Castle Nathria on Mythic difficulty.',
    icon: 3670322,
  },
  { id: 15000, name: 'Glory of the Nathria Raider', description: '…', icon: 1 },
];

const raid = (slug: string, name: string, expansionId: number, bosses: [string, string][]) => ({
  id: expansionId * 1000 + bosses.length,
  slug,
  name,
  expansionId,
  starts: {},
  ends: {},
  encounters: bosses.map(([bossSlug, bossName], i) => ({
    id: i + 1,
    slug: bossSlug,
    name: bossName,
  })),
});

/** Blizzard's achievement index, details and media, for `ACHIEVEMENTS`. */
const fakeBlizzard: Route = (request) => {
  const path = request.path.replace(/^\/blizzard\/\w+\//, '');
  if (path === 'data/wow/achievement/index') {
    return {
      status: 200,
      body: { achievements: ACHIEVEMENTS.map(({ id, name }) => ({ id, name })) },
    };
  }
  const detail = /^data\/wow\/achievement\/(\d+)$/.exec(path);
  if (detail) {
    const found = ACHIEVEMENTS.find((a) => a.id === Number(detail[1]));
    return found
      ? { status: 200, body: { id: found.id, description: found.description } }
      : { status: 404, body: {} };
  }
  const media = /^data\/wow\/media\/achievement\/(\d+)$/.exec(path);
  if (media) {
    const found = ACHIEVEMENTS.find((a) => a.id === Number(media[1]));
    return found
      ? { status: 200, body: { assets: [{ key: 'icon', value: iconUrl(found.icon) }] } }
      : { status: 404, body: {} };
  }
  return undefined;
};

const blizzard = () => app.upstream.requestsTo('/blizzard');

async function raids(): Promise<Json> {
  const response = await fetch(`${app.url}/pve/raids`, {
    headers: { authorization: `Bearer ${token}` },
  });
  return (await response.json()) as Json;
}

const bossesOf = (body: Json, slug: string) =>
  Object.fromEntries(
    body.raids
      .find((entry: Json) => entry.slug === slug)
      .encounters.map((boss: Json) => [boss.slug, boss.iconUrl]),
  );

beforeAll(async () => {
  app = await bootTestApp({ env: { RATE_LIMIT_API_PER_MINUTE: '1000' } });
  ({ db, drop } = await openTestDatabase(app.dbName));

  await db.collection('raids').insertMany([
    raid('sepulcher-of-the-first-ones', 'Sepulcher of the First Ones', 9, [
      ['artificer-xymox', "Artificer Xy'mox"],
    ]),
    raid('fated-castle-nathria', 'Fated Castle Nathria', 9, [
      ['fated-artificer-xymox', "Fated Artificer Xy'mox"],
    ]),
    raid('castle-nathria', 'Castle Nathria', 9, [
      ['artificer-xymox', "Artificer Xy'mox"],
      ['sludgefist', 'Sludgefist'],
    ]),
    raid('blackrock-depths', 'Blackrock Depths', 10, [['lord-roccor', 'Lord Roccor']]),
  ]);
});

afterAll(async () => {
  await drop?.();
  await resetRedis(app);
  await app?.close();
});

beforeEach(async () => {
  await resetRedis(app);
  app.upstream.reset();
  app.upstream.route(fakeBlizzard);
  token = (await anonymousTokens(app)).access_token;
});

describe('BossIconsJob', () => {
  it('finds each boss’s icon on Blizzard, stores them in Redis, and every raid shows them', async () => {
    const pass = await app.app.get(BossIconsJob).run();

    expect(pass).toEqual({ bosses: 5, withIcon: 4, found: 4, requests: 6, complete: true });
    // The index (English, static), Xy'mox's two descriptions to pick its raid's,
    // and three icons: the Fated raid reuses Castle Nathria's.
    expect(
      blizzard()
        .map((r) => r.path.replace(/^\/blizzard\/\w+\//, ''))
        .sort(),
    ).toEqual([
      'data/wow/achievement/14359',
      'data/wow/achievement/15481',
      'data/wow/achievement/index',
      'data/wow/media/achievement/14359',
      'data/wow/media/achievement/14360',
      'data/wow/media/achievement/15481',
    ]);
    const index = blizzard().find((r) => r.path.endsWith('/achievement/index'))!;
    expect(index.query.get('namespace')).toMatch(/^static-/);
    expect(index.query.get('locale')).toBe('en_US');

    const body = await raids();
    expect(bossesOf(body, 'castle-nathria')).toEqual({
      'artificer-xymox': iconUrl(3614360),
      sludgefist: iconUrl(3670322),
    });
    expect(bossesOf(body, 'sepulcher-of-the-first-ones')).toEqual({
      'artificer-xymox': iconUrl(4254076),
    });
    expect(bossesOf(body, 'fated-castle-nathria')).toEqual({
      'fated-artificer-xymox': iconUrl(3614360),
    });
    expect(bossesOf(body, 'blackrock-depths')).toEqual({ 'lord-roccor': null });

    // In Redis, apart from the catalogue, which carries none.
    const cache = app.app.get(CacheService);
    expect(Object.keys((await cache.get<Json>(BOSS_ICONS_CACHE_KEY))!)).toHaveLength(4);
    const catalogue = await cache.get<Json[]>(RAIDS_CACHE_KEY);
    expect(JSON.stringify(catalogue ?? [])).not.toContain('iconUrl');
  });

  it('asks only for the bosses still without an icon on the next pass', async () => {
    const job = app.app.get(BossIconsJob);
    await job.run();
    app.upstream.requests.length = 0;

    const again = await job.run();

    // Only Lord Roccor is left: the index, and no achievement can be his.
    expect(again).toEqual({ bosses: 5, withIcon: 4, found: 0, requests: 1, complete: true });
    expect(blizzard()).toHaveLength(1);
  });

  it('runs once a day across replicas: the claim in Redis lets one pass through', async () => {
    const job = app.app.get(BossIconsJob);

    expect(await job.runIfDue()).toMatchObject({ found: 4, complete: true });
    expect(await job.runIfDue()).toBeNull();
  });

  it('runs again at once when the catalogue’s bosses change, not only the next day', async () => {
    const job = app.app.get(BossIconsJob);
    await job.runIfDue();
    // The stamp of a pass over other bosses: a raid was added since.
    const redis = app.app.get(RedisService);
    await redis.client.set(redis.key('job', 'boss-icons', 'done'), 'other-bosses');

    expect(await job.runIfDue()).toMatchObject({ complete: true });
    expect(await job.runIfDue()).toBeNull();
  });

  it('waits for a pass running elsewhere, and runs once its lock is gone (a killed pod’s expires)', async () => {
    const job = app.app.get(BossIconsJob);
    const redis = app.app.get(RedisService);
    const lock = redis.key('job', 'boss-icons', 'lock');
    await redis.client.set(lock, 'killed-replica', { expiration: { type: 'EX', value: 600 } });

    expect(await job.runIfDue()).toBeNull();
    await redis.client.del(lock);
    expect(await job.runIfDue()).toMatchObject({ complete: true });
  });

  it('keeps what a failed pass found, and gives the claim up for a retry', async () => {
    const job = app.app.get(BossIconsJob);
    // Sludgefist's icon cannot be read.
    app.upstream.route((request) =>
      request.path.endsWith('/media/achievement/14360') ? { status: 500, body: {} } : undefined,
    );

    const failed = await job.runIfDue();
    expect(failed).toMatchObject({ complete: false });
    expect(bossesOf(await raids(), 'castle-nathria').sludgefist).toBeNull();

    // The claim was given up: the next look runs again, and finishes.
    app.upstream.reset();
    app.upstream.route(fakeBlizzard);
    const retried = await job.runIfDue();
    expect(retried).toMatchObject({ complete: true, withIcon: 4 });
    expect(bossesOf(await raids(), 'castle-nathria').sludgefist).toBe(iconUrl(3670322));
  });

  it('shows every boss without an icon before the first pass', async () => {
    const body = await raids();

    expect(bossesOf(body, 'castle-nathria')).toEqual({ 'artificer-xymox': null, sludgefist: null });
  });
});
