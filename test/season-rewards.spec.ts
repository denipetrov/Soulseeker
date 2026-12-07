import type { Db } from 'mongodb';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  anonymousTokens,
  bootTestApp,
  resetRedis,
  type Json,
  type TestApp,
} from './support/app.js';
import { openTestDatabase } from './support/database.js';

let app: TestApp;
let db: Db;
let drop: () => Promise<void>;
let token: string;

const mount = (mountId: number, name: string) => ({
  mountId,
  name,
  spellId: mountId * 10,
  faction: null,
  achievementId: null,
  achievementName: null,
  creatureDisplayId: mountId * 100,
  image: `https://render.example/${mountId}.jpg`,
});

const set = (classId: number) => ({
  transmogSetId: 4000 + classId,
  name: `Set ${classId}`,
  elite: true,
  classes: [{ id: classId, name: `Class ${classId}` }],
  pieces: [
    {
      slot: 'HEAD',
      appearanceId: 100 + classId,
      displayId: 9000 + classId,
      icon: `https://render.example/icons/${classId}.jpg`,
      itemIds: [1, 2],
    },
    { slot: 'FEET', appearanceId: 200 + classId, displayId: 0, icon: null, itemIds: [3] },
  ],
});

const UPDATED = new Date('2026-12-01T00:00:00Z');

/** Seasons 40 to 42; 42 is the running one, built by Rankwarden and not settled yet. */
const PVP = [40, 41, 42].map((seasonId) => ({
  seasonId,
  expansion: seasonId === 40 ? 'The War Within' : 'Midnight',
  expansionSeason: seasonId === 40 ? 3 : seasonId - 40,
  name: `Season ${seasonId}`,
  prefix: `Prefix ${seasonId}`,
  gladiatorMount: mount(seasonId, `Gladiator ${seasonId}`),
  viciousMounts: [],
  sets: [set(1), set(2)],
  ...(seasonId === 42
    ? { source: 'runtime', endedSeenAt: null, settledAt: null }
    : { source: 'catalogue' }),
  updatedAt: UPDATED,
}));

const reward = (tier: string, achievementId: number) => ({
  achievementId,
  achievementName: `${tier} achievement`,
  tier,
  description: `Title: The ${tier}`,
  title: `The ${tier}`,
  mount: null,
  item: null,
});

/**
 * Stored out of order, so the answer's order can only come from the
 * catalogue. `season-df-1` is not in the catalogue: it goes last.
 */
const MPLUS = [
  { slug: 'season-mn-1', expansion: 'Midnight', expansionSeason: 1 },
  { slug: 'season-df-1', expansion: 'Dragonflight', expansionSeason: 1 },
  { slug: 'season-tww-3', expansion: 'The War Within', expansionSeason: 3 },
  { slug: 'season-mn-2', expansion: 'Midnight', expansionSeason: 2 },
].map((season) => ({
  ...season,
  name: `${season.expansion} Season ${season.expansionSeason}`,
  rewards: [reward('conqueror', 1), reward('master', 2)],
  source: 'catalogue',
  updatedAt: UPDATED,
}));

const CATALOGUE = [
  {
    slug: 'season-tww-3',
    name: 'TWW Season 3',
    expansionId: 10,
    starts: { us: new Date('2025-08-12') },
  },
  {
    slug: 'season-mn-1',
    name: 'MN Season 1',
    expansionId: 11,
    starts: { us: new Date('2026-03-03') },
  },
  {
    slug: 'season-mn-2',
    name: 'MN Season 2',
    expansionId: 11,
    starts: { us: new Date('2026-08-18') },
  },
];

async function get(path: string): Promise<{ status: number; body: Json }> {
  const response = await fetch(`${app.url}${path}`, {
    headers: { authorization: `Bearer ${token}` },
  });

  return { status: response.status, body: (await response.json()) as Json };
}

beforeAll(async () => {
  app = await bootTestApp({ env: { RATE_LIMIT_API_PER_MINUTE: '1000' } });
  ({ db, drop } = await openTestDatabase(app.dbName));

  const pvp = db.collection('pvp_season_rewards');
  await pvp.createIndex({ seasonId: 1 }, { name: 'pvp_season_rewards_season', unique: true });
  await pvp.insertMany(PVP.map((season) => ({ ...season })));

  const mplus = db.collection('mplus_season_rewards');
  await mplus.createIndex({ slug: 1 }, { name: 'mplus_season_rewards_slug', unique: true });
  await mplus.insertMany(MPLUS.map((season) => ({ ...season })));

  await db.collection('mplus_seasons').insertMany(CATALOGUE.map((season) => ({ ...season })));
});

afterAll(async () => {
  await drop?.();
  await resetRedis(app);
  await app?.close();
});

beforeEach(async () => {
  await resetRedis(app);
  token = (await anonymousTokens(app)).access_token;
});

describe('GET /pvp/season-rewards', () => {
  it('answers the newest season by default, without the season list or bookkeeping', async () => {
    const { status, body } = await get('/pvp/season-rewards');

    expect(status).toBe(200);
    expect(body).toEqual({
      season: {
        seasonId: 42,
        name: 'Season 42',
        expansion: 'Midnight',
        expansionSeason: 2,
        prefix: 'Prefix 42',
        gladiatorMount: mount(42, 'Gladiator 42'),
        viciousMounts: [],
        sets: [set(1), set(2)],
        provisional: true,
      },
      seasons: null,
    });
  });

  it('answers a past season, final, and lists every season newest first on request', async () => {
    const { status, body } = await get('/pvp/season-rewards?season=40&includeSeasons=true');

    expect(status).toBe(200);
    expect(body.season).toMatchObject({ seasonId: 40, prefix: 'Prefix 40', provisional: false });
    expect(body.seasons).toEqual(
      [42, 41, 40].map((seasonId) => ({
        seasonId,
        name: `Season ${seasonId}`,
        expansion: seasonId === 40 ? 'The War Within' : 'Midnight',
        expansionSeason: seasonId === 40 ? 3 : seasonId - 40,
        prefix: `Prefix ${seasonId}`,
      })),
    );
  });

  it('sends each set’s pieces as stored, and nothing Rankwarden adds that it does not know', async () => {
    const rewards = db.collection('pvp_season_rewards');
    await rewards.updateOne(
      { seasonId: 41 },
      { $set: { 'sets.0.internal': true, 'sets.0.pieces.0.wagoRow': 7, futureField: 'x' } },
    );

    try {
      const { body } = await get('/pvp/season-rewards?season=41');
      const season = body.season as Json;

      expect(season).not.toHaveProperty('futureField');
      expect((season.sets as Json[])[0]).toEqual(set(1));
    } finally {
      await rewards.updateOne(
        { seasonId: 41 },
        { $unset: { 'sets.0.internal': '', 'sets.0.pieces.0.wagoRow': '', futureField: '' } },
      );
    }
  });

  it('takes `current` as the newest season', async () => {
    const { body } = await get('/pvp/season-rewards?season=current');

    expect(body.season).toMatchObject({ seasonId: 42 });
  });

  it('serves a season from the cache once read', async () => {
    await get('/pvp/season-rewards?season=41');
    await db
      .collection('pvp_season_rewards')
      .updateOne({ seasonId: 41 }, { $set: { prefix: 'Changed' } });

    try {
      const { body } = await get('/pvp/season-rewards?season=41');
      expect(body.season).toMatchObject({ prefix: 'Prefix 41' });
    } finally {
      await db
        .collection('pvp_season_rewards')
        .updateOne({ seasonId: 41 }, { $set: { prefix: 'Prefix 41' } });
    }
  });

  it('answers 404 for a season without rewards', async () => {
    const { status, body } = await get('/pvp/season-rewards?season=7');

    expect(status).toBe(404);
    expect(body).toMatchObject({ message: 'No rewards for PvP season 7' });
  });

  it.each(['abc', '0', '-1', '4.5'])('answers 400 for season=%s', async (season) => {
    const { status, body } = await get(`/pvp/season-rewards?season=${season}`);

    expect(status).toBe(400);
    expect(body).toMatchObject({ issues: [{ path: 'season' }] });
  });

  it('answers 400 for an includeSeasons other than true or false', async () => {
    const { status, body } = await get('/pvp/season-rewards?includeSeasons=yes');

    expect(status).toBe(400);
    expect(body).toMatchObject({ issues: [{ path: 'includeSeasons' }] });
  });
});

describe('GET /pve/season-rewards', () => {
  it('answers the newest season by the catalogue, without the season list', async () => {
    const { status, body } = await get('/pve/season-rewards');

    expect(status).toBe(200);
    expect(body).toEqual({
      season: {
        slug: 'season-mn-2',
        name: 'Midnight Season 2',
        expansion: 'Midnight',
        expansionSeason: 2,
        rewards: [reward('conqueror', 1), reward('master', 2)],
        provisional: false,
      },
      seasons: null,
    });
  });

  it('lists every season in the catalogue’s order, one it does not list last', async () => {
    const { status, body } = await get(
      '/pve/season-rewards?season=season-tww-3&includeSeasons=true',
    );

    expect(status).toBe(200);
    expect(body.season).toMatchObject({ slug: 'season-tww-3' });
    expect((body.seasons as { slug: string }[]).map((season) => season.slug)).toEqual([
      'season-mn-2',
      'season-mn-1',
      'season-tww-3',
      'season-df-1',
    ]);
    expect((body.seasons as Json[])[0]).toEqual({
      slug: 'season-mn-2',
      name: 'Midnight Season 2',
      expansion: 'Midnight',
      expansionSeason: 2,
    });
  });

  it('answers 404 for a season without rewards', async () => {
    const { status, body } = await get('/pve/season-rewards?season=season-bfa-1');

    expect(status).toBe(404);
    expect(body).toMatchObject({ message: 'No rewards for Mythic+ season season-bfa-1' });
  });

  it('answers 400 for a season that is not a slug', async () => {
    const { status, body } = await get('/pve/season-rewards?season=Season%20MN%202');

    expect(status).toBe(400);
    expect(body).toMatchObject({ issues: [{ path: 'season' }] });
  });
});

describe('with no rewards stored', () => {
  beforeAll(async () => {
    await db.collection('pvp_season_rewards').deleteMany({});
    await db.collection('mplus_season_rewards').deleteMany({});
  });

  it.each([
    ['/pvp/season-rewards', 'No PvP season has rewards yet'],
    ['/pve/season-rewards', 'No Mythic+ season has rewards yet'],
  ])('%s answers 404', async (path, message) => {
    const { status, body } = await get(path);

    expect(status).toBe(404);
    expect(body).toMatchObject({ message });
  });
});
