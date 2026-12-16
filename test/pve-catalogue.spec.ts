import type { Db } from 'mongodb';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { RedisService } from '../src/redis/redis.service.js';
import {
  MPLUS_SEASONS_CACHE_KEY,
  PveCatalogue,
  RAIDS_CACHE_KEY,
} from '../src/seasons/pve-catalogue.service.js';
import { bootTestApp, resetRedis, type TestApp } from './support/app.js';
import { openTestDatabase } from './support/database.js';

let app: TestApp;
let db: Db;
let drop: () => Promise<void>;

const encounter = (id: number, slug: string, name: string) => ({ id, slug, name });
/** As the catalogue serves a boss: with its icon, none stored here. */
const served = (id: number, slug: string, name: string) => ({
  ...encounter(id, slug, name),
  iconUrl: null,
});

beforeAll(async () => {
  // A 1 s TTL, so the last test can see a list expire.
  app = await bootTestApp({ env: { PVE_CATALOGUE_TTL_SECONDS: '1' } });
  ({ db, drop } = await openTestDatabase(app.dbName));

  await db.collection('raids').insertMany([
    {
      id: 1273,
      slug: 'nerubar-palace',
      name: 'Nerub-ar Palace',
      shortName: 'NP',
      icon: 'inv_achievement_raid_nerubarpalace',
      expansionId: 10,
      starts: { us: new Date('2024-09-10T15:00:00Z'), eu: new Date('2024-09-11T07:00:00Z') },
      // EU still open: Raider.io's placeholder end.
      ends: { us: new Date('2025-02-25T15:00:00Z'), eu: new Date('2030-01-01T00:00:00Z') },
      catalogueUpdatedAt: new Date(),
      encounters: [
        { ...encounter(2902, 'ulgrax-the-devourer', 'Ulgrax the Devourer'), extra: true },
        encounter(2922, 'queen-ansurek', 'Queen Ansurek'),
      ],
      guilds: { world: { mythic: [{ rank: 1, guildId: 7 }] } },
    },
    {
      id: 1296,
      slug: 'liberation-of-undermine',
      name: 'Liberation of Undermine',
      expansionId: 10,
      starts: { us: new Date('2025-03-04T15:00:00Z') },
      encounters: [encounter(3009, 'vexie-and-the-geargrinders', 'Vexie and the Geargrinders')],
    },
    {
      id: 1200,
      slug: 'aberrus-the-shadowed-crucible',
      name: 'Aberrus, the Shadowed Crucible',
      expansionId: 9,
      starts: { us: new Date('2023-05-09T15:00:00Z') },
      encounters: [],
    },
  ]);

  await db.collection('mplus_seasons').insertMany([
    {
      slug: 'season-tww-1',
      name: 'TWW Season 1',
      expansionId: 10,
      starts: { us: new Date('2024-09-17T15:00:00Z') },
      dungeonIds: [9527, 14938],
      // As Rankwarden stores them: only the quantiles' overall minimum score is kept.
      cutoffs: {
        us: {
          status: 'ok',
          keystones: { keystoneMaster: { score: 2000 }, keystoneHero: { score: 2500 } },
          quantiles: {
            p999: { score: null, all: { quantile: 0.999, minScore: 3487.2 }, horde: {} },
            p990: { score: null, all: { quantile: 0.99, minScore: 2950 } },
          },
        },
        eu: { status: 'missing' },
      },
    },
    {
      slug: 'season-mn-2',
      name: 'MN Season 2',
      expansionId: 11,
      starts: { us: new Date('2026-08-18T15:00:00Z') },
      dungeonIds: [1, 2, 3],
      archive: { status: 'incomplete' },
    },
  ]);
});

afterAll(async () => {
  await drop?.();
  await resetRedis(app);
  await app?.close();
});

describe('PveCatalogue', () => {
  it('holds slugs, names, bosses, icons, dates and dungeon ids, newest first, and nothing else', async () => {
    const catalogue = app.app.get(PveCatalogue);

    const [raids, mplusSeasons] = await Promise.all([catalogue.raids(), catalogue.mplusSeasons()]);

    expect(raids).toEqual([
      {
        slug: 'liberation-of-undermine',
        name: 'Liberation of Undermine',
        shortName: null,
        expansionId: 10,
        icon: null,
        starts: { us: '2025-03-04T15:00:00.000Z' },
        ends: {},
        encounters: [served(3009, 'vexie-and-the-geargrinders', 'Vexie and the Geargrinders')],
      },
      {
        slug: 'nerubar-palace',
        name: 'Nerub-ar Palace',
        shortName: 'NP',
        expansionId: 10,
        icon: 'inv_achievement_raid_nerubarpalace',
        starts: { us: '2024-09-10T15:00:00.000Z', eu: '2024-09-11T07:00:00.000Z' },
        ends: { us: '2025-02-25T15:00:00.000Z', eu: null },
        encounters: [
          served(2902, 'ulgrax-the-devourer', 'Ulgrax the Devourer'),
          served(2922, 'queen-ansurek', 'Queen Ansurek'),
        ],
      },
      {
        slug: 'aberrus-the-shadowed-crucible',
        name: 'Aberrus, the Shadowed Crucible',
        shortName: null,
        expansionId: 9,
        icon: null,
        starts: { us: '2023-05-09T15:00:00.000Z' },
        ends: {},
        encounters: [],
      },
    ]);
    expect(mplusSeasons).toEqual([
      {
        slug: 'season-mn-2',
        name: 'MN Season 2',
        dungeonIds: [1, 2, 3],
        expansionId: 11,
        cutoffs: {},
        keystoneMasterScore: null,
      },
      {
        slug: 'season-tww-1',
        name: 'TWW Season 1',
        dungeonIds: [9527, 14938],
        expansionId: 10,
        cutoffs: { us: { p999: 3487.2, p990: 2950 }, eu: { p999: null, p990: null } },
        // Only the Keystone Master score of the keystone-title cutoffs is kept.
        keystoneMasterScore: 2000,
      },
    ]);
    expect((await catalogue.currentExpansionRaids()).map((raid) => raid.slug)).toEqual([
      'liberation-of-undermine',
      'nerubar-palace',
    ]);
    expect(await catalogue.raidSlugs()).toEqual([
      'liberation-of-undermine',
      'nerubar-palace',
      'aberrus-the-shadowed-crucible',
    ]);
    expect(await catalogue.mplusSeason('season-tww-1')).toMatchObject({
      dungeonIds: [9527, 14938],
    });
    expect(await catalogue.raid('no-such-raid')).toBeNull();
  });

  it('keeps the raids in Redis, one list for every replica, filled when missing', async () => {
    const catalogue = app.app.get(PveCatalogue);
    const redis = app.app.get(RedisService);
    const key = redis.key('cache', RAIDS_CACHE_KEY);
    await redis.client.del(key);

    const first = await catalogue.raidSlugs();
    expect(
      JSON.parse((await redis.client.get(key))!).map((raid: { slug: string }) => raid.slug),
    ).toEqual(first);
    expect(await redis.client.ttl(key)).toBeGreaterThan(0);

    // What another replica wrote is what this one serves.
    await redis.client.set(key, JSON.stringify([{ slug: 'from-another-pod', encounters: [] }]));
    expect(await catalogue.raidSlugs()).toEqual(['from-another-pod']);

    // Missing again: read from Mongo on the next call.
    await db.collection('raids').insertOne({
      id: 2000,
      slug: 'manaforge-omega',
      name: 'Manaforge Omega',
      expansionId: 10,
      starts: { us: new Date('2025-08-05T15:00:00Z') },
      encounters: [],
    });
    await redis.client.del(key);
    expect(await catalogue.raidSlugs()).toEqual(['manaforge-omega', ...first]);
  });

  it('keeps the Mythic+ seasons in Redis the same way', async () => {
    const catalogue = app.app.get(PveCatalogue);
    const redis = app.app.get(RedisService);
    const key = redis.key('cache', MPLUS_SEASONS_CACHE_KEY);
    await redis.client.del(key);

    const first = await catalogue.mplusSeasonSlugs();
    expect(
      JSON.parse((await redis.client.get(key))!).map((season: { slug: string }) => season.slug),
    ).toEqual(first);
    expect(await redis.client.ttl(key)).toBeGreaterThan(0);

    // Cached: a season Rankwarden adds is not seen until the key is missing.
    await db.collection('mplus_seasons').insertOne({
      slug: 'season-mn-3',
      name: 'MN Season 3',
      expansionId: 11,
      starts: { us: new Date('2027-01-12T15:00:00Z') },
      dungeonIds: [4],
    });
    expect(await catalogue.mplusSeasonSlugs()).toEqual(first);

    await redis.client.del(key);
    expect(await catalogue.mplusSeasonSlugs()).toEqual(['season-mn-3', ...first]);
  });

  it('reads Mongo again once the TTL has passed', async () => {
    const catalogue = app.app.get(PveCatalogue);
    await catalogue.raidSlugs();
    await db.collection('raids').insertOne({
      id: 3000,
      slug: 'march-on-queldanas',
      name: "March on Quel'Danas",
      expansionId: 11,
      starts: { us: new Date('2026-12-01T15:00:00Z') },
      encounters: [],
    });

    // The suite runs with a 1 s TTL.
    await new Promise((resolve) => setTimeout(resolve, 1_100));
    expect((await catalogue.raidSlugs())[0]).toBe('march-on-queldanas');
  });
});
