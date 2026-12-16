import { createClient } from 'redis';
import type { Db } from 'mongodb';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { PvpSeasonsService } from '../src/pvp/seasons/pvp-seasons.service.js';
import {
  anonymousTokens,
  bootTestApp,
  resetRedis,
  type Json,
  type TestApp,
} from './support/app.js';
import { openTestDatabase } from './support/database.js';
import { testRedisUrl } from './support/redis.js';

let app: TestApp;
let db: Db;
let drop: () => Promise<void>;
let seasons: PvpSeasonsService;

const rewards = (cutoff3v3: number) => [
  {
    bracket: '3v3',
    faction: null,
    ratingCutoff: cutoff3v3,
    title: 'Gladiator',
    achievementId: 1,
    specialization: null,
  },
  {
    bracket: 'shuffle-mage-fire',
    faction: null,
    ratingCutoff: 2492,
    title: 'Legend',
    achievementId: 2,
    specialization: { id: 63, name: 'Fire' },
  },
];

async function seed(): Promise<void> {
  await db.collection('archive_seasons').deleteMany({});
  await db.collection('season_state').deleteMany({});
  await db.collection('archive_seasons').insertMany([
    {
      region: 'eu',
      seasonId: 41,
      name: 'Season 41',
      startsAt: new Date('2026-03-18T04:00:00Z'),
      endsAt: new Date('2026-08-11T20:00:00Z'),
      archivedAt: new Date(),
      brackets: 83,
      entries: 309389,
      failedBrackets: [],
      rewards: rewards(3154),
    },
    // A season Blizzard does not serve, kept by Rankwarden for its rewards alone.
    {
      region: 'eu',
      seasonId: 7,
      startsAt: null,
      endsAt: null,
      archivedAt: new Date(),
      brackets: 0,
      entries: 0,
      failedBrackets: [],
      unarchivable: true,
      achievementsSource: 'static',
      achievements: [{ achievementId: 3336, name: 'Deadly Gladiator', title: 'Deadly Gladiator' }],
    },
  ]);
  await db.collection('season_state').insertMany([
    {
      region: 'eu',
      seasonId: 42,
      name: 'Season 42',
      startsAt: new Date('2026-08-18T15:00:00Z'),
      endsAt: null,
      observedAt: new Date(),
      rewards: rewards(2858),
    },
  ]);

  // The ladders: season 41 archived with 3v3 and a Shuffle spec ladder; season
  // 42 live with 2v2 and Blitz. Rows of other seasons and regions count for none.
  const row = (seasonId: number, region: string, rating = 1800) => ({ seasonId, region, rating });
  for (const name of [
    'archive_entries',
    '2v2_ratings',
    '3v3_ratings',
    'shuffle_ratings',
    'blitz_ratings',
  ]) {
    await db.collection(name).deleteMany({});
  }
  await db.collection('archive_entries').insertMany([
    { ...row(41, 'eu'), bracket: '3v3' },
    { ...row(41, 'eu'), bracket: 'shuffle-mage-fire' },
    { ...row(40, 'eu'), bracket: 'rbg' },
    { ...row(41, 'us'), bracket: 'blitz-druid-feral' },
  ]);
  await db.collection('2v2_ratings').insertOne(row(42, 'eu'));
  await db.collection('blitz_ratings').insertOne(row(42, 'eu'));
  await db.collection('3v3_ratings').insertOne(row(42, 'us'));
  await db.collection('shuffle_ratings').insertOne(row(41, 'eu'));
}

/** The TTL Redis holds for one of this service's keys. */
async function ttlOf(key: string): Promise<number> {
  const client = createClient({ url: testRedisUrl() });
  await client.connect();
  try {
    return await client.ttl(`${app.redisPrefix}cache:${key}`);
  } finally {
    await client.close();
  }
}

/** Drops one of this service's keys, as its TTL would. */
async function deleteKey(key: string): Promise<void> {
  const client = createClient({ url: testRedisUrl() });
  await client.connect();
  try {
    await client.del(`${app.redisPrefix}cache:${key}`);
  } finally {
    await client.close();
  }
}

beforeAll(async () => {
  app = await bootTestApp();
  ({ db, drop } = await openTestDatabase(app.dbName));
  seasons = app.app.get(PvpSeasonsService);
});

beforeEach(async () => {
  await resetRedis(app);
  await seed();
});

afterAll(async () => {
  await drop?.();
  await resetRedis(app);
  await app?.close();
});

describe('PvpSeasonsService', () => {
  it('fills the cache from both collections on a miss, for an hour', async () => {
    const current = await seasons.currentSeason('eu');

    expect(current).toMatchObject({ seasonId: 42, current: true, final: false });
    expect(current?.cutoffs['3v3']?.rating).toBe(2858);

    // Every season is cached, not only the one asked for.
    expect(await ttlOf('pvp:v2:season:eu:41')).toBeGreaterThan(3590);
    expect(await ttlOf('pvp:v2:season:eu:42')).toBeGreaterThan(3590);
    expect(await ttlOf('pvp:v2:seasons')).toBeGreaterThan(3590);
  });

  it('answers from the cache without MongoDB once filled', async () => {
    await seasons.season('eu', 41);
    await db.collection('archive_seasons').deleteMany({});
    await db.collection('season_state').deleteMany({});

    expect((await seasons.season('eu', 41))?.cutoffs['3v3']?.rating).toBe(3154);
    expect(await seasons.cutoff('eu', 42, 'shuffle-mage-fire')).toMatchObject({ rating: 2492 });
  });

  it('knows a season that does not exist from a cold cache', async () => {
    await seasons.season('eu', 41);
    // Gone from Mongo: if it reloaded, the season would vanish.
    await db.collection('archive_seasons').deleteMany({});

    expect(await seasons.season('eu', 7)).toBeNull();
    expect(await seasons.season('eu', 41)).not.toBeNull();
  });

  it('lists a region newest first, and nothing for a region without seasons', async () => {
    // Not season 7: it is unarchivable, with no ladder.
    expect((await seasons.seasons('eu')).map((s) => s.seasonId)).toEqual([42, 41]);
    expect(await seasons.seasons('kr')).toEqual([]);
  });

  it('reloads after the cache is cleared, picking up changes', async () => {
    await seasons.season('eu', 42);
    await db
      .collection('season_state')
      .updateOne({ region: 'eu' }, { $set: { 'rewards.0.ratingCutoff': 2900 } });

    expect((await seasons.cutoff('eu', 42, '3v3'))?.rating).toBe(2858);

    await resetRedis(app);
    expect((await seasons.cutoff('eu', 42, '3v3'))?.rating).toBe(2900);
  });

  it("reads several regions' live seasons and a region's seasons at once", async () => {
    expect(
      (await seasons.currentSeasonsOf(['eu', 'us', 'eu'])).map((s) => s?.seasonId ?? null),
    ).toEqual([42, null, 42]);
    expect((await seasons.regionSeasons('eu')).map((s) => s.seasonId)).toEqual([42, 41]);
    expect(await seasons.regionSeasons('kr')).toEqual([]);
  });

  it('reloads every season when one of them has expired, keeping the ones still cached', async () => {
    await seasons.regionSeasons('eu');
    await db
      .collection('season_state')
      .updateOne({ region: 'eu' }, { $set: { 'rewards.0.ratingCutoff': 2900 } });
    await deleteKey('pvp:v2:season:eu:41');

    const [live, archived] = await seasons.regionSeasons('eu');
    // 42 was still cached; 41 came back from the reload.
    expect(live?.cutoffs['3v3']?.rating).toBe(2858);
    expect(archived).toMatchObject({ seasonId: 41 });
    expect(await ttlOf('pvp:v2:season:eu:41')).toBeGreaterThan(3590);
  });

  it('answers null for 2v2, which awards no title', async () => {
    expect(await seasons.cutoff('eu', 42, '2v2')).toBeNull();
  });
});

describe('GET /pvp/seasons', () => {
  async function list(): Promise<{ status: number; body: Json }> {
    const { access_token: token } = await anonymousTokens(app);
    const response = await fetch(`${app.url}/pvp/seasons`, {
      headers: { authorization: `Bearer ${token}` },
    });

    return { status: response.status, body: (await response.json()) as Json };
  }

  it('lists every season newest first, each region with its dates and core cutoffs', async () => {
    const { status, body } = await list();

    expect(status).toBe(200);
    expect(body).toEqual({
      seasons: [
        {
          seasonId: 42,
          name: 'Season 42',
          current: true,
          brackets: ['2v2', 'blitz'],
          regions: {
            eu: {
              startsAt: '2026-08-18T15:00:00.000Z',
              endsAt: null,
              current: true,
              final: false,
              rewardsFetchedAt: null,
              brackets: ['2v2', 'blitz'],
              cutoffs: {
                '3v3': { rating: 2858, title: 'Gladiator', achievementId: 1, factions: null },
                rbg: null,
              },
            },
          },
        },
        {
          seasonId: 41,
          name: 'Season 41',
          current: false,
          brackets: ['3v3', 'shuffle'],
          regions: {
            eu: {
              startsAt: '2026-03-18T04:00:00.000Z',
              endsAt: '2026-08-11T20:00:00.000Z',
              current: false,
              final: true,
              rewardsFetchedAt: null,
              brackets: ['3v3', 'shuffle'],
              cutoffs: {
                '3v3': { rating: 3154, title: 'Gladiator', achievementId: 1, factions: null },
                rbg: null,
              },
            },
          },
        },
      ],
    });
    expect(await ttlOf('pvp:v2:season-list')).toBeGreaterThan(3590);
  });

  it('answers from the cache once filled', async () => {
    await list();
    await db.collection('archive_seasons').deleteMany({});

    expect((await list()).body.seasons).toHaveLength(2);
  });

  it('needs a token', async () => {
    expect((await fetch(`${app.url}/pvp/seasons`)).status).toBe(401);
  });
});
