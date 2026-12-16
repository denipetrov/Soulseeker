import type { Db } from 'mongodb';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { SEED_SPEC_TABLE, specSlugOf, useSpecTable } from '../src/pvp/specs.js';
import { CacheService } from '../src/redis/cache.service.js';
import { RedisService } from '../src/redis/redis.service.js';
import { SPECS_CACHE_KEY, SpecsJob } from '../src/specs/specs.job.js';
import { anonymousTokens, bootTestApp, resetRedis, type TestApp } from './support/app.js';
import { openTestDatabase } from './support/database.js';
import type { Route } from './support/fake-upstream.js';

let app: TestApp;
let db: Db;
let drop: () => Promise<void>;
let token: string;

/** A class Blizzard adds, with one released spec and one it lists but answers 404 for. */
const TINKER = { id: 14, name: 'Tinker' };
const GEARWRIGHT = { id: 1499, name: 'Gearwright', classId: 14, role: 'DAMAGE' };
const WITCH = { id: 1496, name: 'Witch' };

let failSpecRecords = false;

/** Blizzard's class and spec indexes and spec records: spirit-link's, plus the above. */
const fakeBlizzard: Route = (request) => {
  const path = request.path.replace(/^\/blizzard\/\w+\//, '');
  if (path === 'data/wow/playable-class/index') {
    return {
      status: 200,
      body: { classes: [...SEED_SPEC_TABLE.classes.map(({ id, name }) => ({ id, name })), TINKER] },
    };
  }
  if (path === 'data/wow/playable-specialization/index') {
    return {
      status: 200,
      body: {
        character_specializations: [
          ...SEED_SPEC_TABLE.specs.map(({ id, name }) => ({ id, name })),
          { id: GEARWRIGHT.id, name: GEARWRIGHT.name },
          WITCH,
        ],
      },
    };
  }
  const record = /^data\/wow\/playable-specialization\/(\d+)$/.exec(path);
  if (record) {
    if (failSpecRecords) return { status: 500, body: {} };
    return Number(record[1]) === GEARWRIGHT.id
      ? {
          status: 200,
          body: {
            id: GEARWRIGHT.id,
            name: GEARWRIGHT.name,
            playable_class: { id: GEARWRIGHT.classId, name: TINKER.name },
            role: { type: GEARWRIGHT.role, name: 'Damage' },
          },
        }
      : { status: 404, body: {} };
  }
  return undefined;
};

const blizzard = () => app.upstream.requestsTo('/blizzard');

/** The Mythic+ leaderboard filtered by class and spec: what a new class needs to pass. */
async function board(query: string): Promise<{ status: number; body: unknown }> {
  const response = await fetch(`${app.url}/pve/mplus-leaderboard?region=us&${query}`, {
    headers: { authorization: `Bearer ${token}` },
  });
  return { status: response.status, body: await response.json() };
}

const claimKey = () => app.app.get(RedisService).key('job', 'specs');

beforeAll(async () => {
  app = await bootTestApp();
  ({ db, drop } = await openTestDatabase(app.dbName));
  await db.collection('mplus_seasons').insertOne({
    slug: 'season-mn-2',
    name: 'MN Season 2',
    expansionId: 11,
    starts: { us: new Date('2026-08-18T15:00:00Z') },
    dungeonIds: [],
  });
  await db.collection('mplus_season_state').insertOne({ region: 'us', season: 'season-mn-2' });
});

afterAll(async () => {
  useSpecTable(SEED_SPEC_TABLE);
  await drop?.();
  await resetRedis(app);
  await app?.close();
});

beforeEach(async () => {
  useSpecTable(SEED_SPEC_TABLE);
  failSpecRecords = false;
  await resetRedis(app);
  app.upstream.reset();
  app.upstream.route(fakeBlizzard);
  token = (await anonymousTokens(app)).access_token;
});

describe('SpecsJob', () => {
  it('takes a class and spec Blizzard adds: the filters accept them without a deploy', async () => {
    expect(await board('class=tinker')).toMatchObject({
      status: 400,
      body: { issues: [{ path: 'class', message: 'is not a known class' }] },
    });

    const pass = await app.app.get(SpecsJob).check();

    // Two indexes, then a record only for the two specs spirit-link lacks.
    expect(pass).toEqual({
      classes: 14,
      specs: 41,
      beyondSeed: ['tinker-gearwright'],
      unreleased: 1,
      requests: 4,
    });
    expect(blizzard().map((r) => r.path.replace(/^\/blizzard\/\w+\//, ''))).toEqual(
      expect.arrayContaining([
        'data/wow/playable-specialization/1499',
        'data/wow/playable-specialization/1496',
      ]),
    );
    expect(specSlugOf(GEARWRIGHT.id)).toBe('gearwright');

    expect((await board('class=tinker&spec=gearwright')).status).toBe(200);
    expect((await board('class=tinker&role=dps')).status).toBe(200);
    // Blizzard has no melee and ranged: a new damage spec has neither.
    expect(await board('class=tinker&subRole=melee')).toMatchObject({
      status: 400,
      body: { issues: [{ path: 'class', message: 'has no melee spec' }] },
    });
  });

  it('lets one replica a day ask Blizzard; the others take what it stored', async () => {
    const job = app.app.get(SpecsJob);
    await job.check();
    app.upstream.reset();
    app.upstream.route(fakeBlizzard);

    // Another replica, still on spirit-link's list.
    useSpecTable(SEED_SPEC_TABLE);
    expect(specSlugOf(GEARWRIGHT.id)).toBeNull();

    expect(await job.check()).toBeNull();
    expect(blizzard()).toHaveLength(0);
    expect(specSlugOf(GEARWRIGHT.id)).toBe('gearwright');
    expect(await app.app.get(CacheService).get(SPECS_CACHE_KEY)).toMatchObject({
      classes: expect.arrayContaining([{ id: 14, slug: 'tinker', name: 'Tinker' }]),
    });
  });

  it('gives the claim up when Blizzard fails, keeping the table it had', async () => {
    failSpecRecords = true;

    await expect(app.app.get(SpecsJob).check()).rejects.toThrow();

    expect(await app.app.get(RedisService).client.exists(claimKey())).toBe(0);
    expect(await app.app.get(CacheService).get(SPECS_CACHE_KEY)).toBeNull();
    expect(specSlugOf(GEARWRIGHT.id)).toBeNull();
    expect(specSlugOf(1480)).toBe('devourer');
  });
});
