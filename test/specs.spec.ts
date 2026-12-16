import type { Db } from 'mongodb';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { raceIdOf, SEED_RACE_IDS, useRaceIds } from '../src/characters/races.js';
import { allSpecs, isSpecOf, SEED_SPEC_TABLE, specSlugOf, useSpecTable } from '../src/pvp/specs.js';
import { CacheService } from '../src/redis/cache.service.js';
import { RedisService } from '../src/redis/redis.service.js';
import { usePlayableData } from '../src/specs/playable-data.js';
import { SPECS_CACHE_KEY, SpecsJob } from '../src/specs/specs.job.js';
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

/** A class Blizzard adds, with one released spec and one it lists but answers 404 for. */
const TINKER = { id: 14, name: 'Tinker' };
const GEARWRIGHT = { id: 1499, name: 'Gearwright', classId: 14, role: 'DAMAGE' };
const WITCH = { id: 1496, name: 'Witch' };
/** A class Blizzard names on race records but has not released (not in its class index). */
const UNRELEASED_CLASS = 99;
/** Races Blizzard lists: the hand list's, and new ones (one id, one per faction plus neutral). */
const RACES = [
  {
    id: 1,
    name: { en_US: 'Human', de_DE: 'Mensch' },
    faction: 'ALLIANCE',
    allied: false,
    classIds: [2, 1, TINKER.id, UNRELEASED_CLASS],
  },
  { id: 25, name: 'Pandaren', faction: 'ALLIANCE', allied: false, classIds: [10] },
  { id: 26, name: 'Pandaren', faction: 'HORDE', allied: false, classIds: [10] },
  { id: 95, name: 'Ethereal', faction: 'ALLIANCE', allied: true, classIds: [8] },
  { id: 96, name: 'Kobold', faction: 'ALLIANCE', allied: false, classIds: [4] },
  { id: 97, name: 'Kobold', faction: 'HORDE', allied: false, classIds: [4] },
  { id: 98, name: 'Kobold', faction: 'NEUTRAL', allied: false, classIds: [4] },
];
const BLIZZARD_ROLES = { tank: 'TANK', healer: 'HEALER', dps: 'DAMAGE' } as const;
/** Beast Mastery's hero talent trees, named in two languages. */
const BEAST_MASTERY_HEROES = [
  { id: 44, name: { en_US: 'Dark Ranger', de_DE: 'Dunkle Waldläuferin' } },
  { id: 43, name: { en_US: 'Pack Leader', de_DE: 'Rudelführer' } },
];
/**
 * The encounter journal: three expansions, one just announced with no
 * instances yet, and "Current Season", which lists only other tiers' instances.
 * Listed out of order, as Blizzard lists them.
 */
const TIERS = [
  { id: 516, name: { en_US: 'Midnight', ko_KR: '한밤' }, instances: [300, 301] },
  { id: 68, name: { en_US: 'Classic', ko_KR: '오리지널' }, instances: [100] },
  { id: 505, name: { en_US: 'Current Season' }, instances: [300, 100] },
  { id: 520, name: { en_US: 'The Last Titan' }, instances: [] },
  { id: 514, name: { en_US: 'The War Within', ko_KR: '내부 전쟁' }, instances: [200] },
];
/** Each instance's own tier. */
const INSTANCE_HOMES: Record<number, number> = { 100: 68, 200: 514, 300: 516, 301: 516 };

let failSpecRecords = false;

/** Blizzard's indexes and records: spirit-link's classes and specs, plus the above. */
const fakeBlizzard: Route = (request) => {
  const path = request.path.replace(/^\/blizzard\/\w+\//, '');
  if (path === 'data/wow/playable-class/index') {
    return {
      status: 200,
      body: {
        classes: [
          ...SEED_SPEC_TABLE.classes.map(({ id, name }) =>
            id === 3 ? { id, name: { en_US: name, de_DE: 'Jäger' } } : { id, name },
          ),
          TINKER,
        ],
      },
    };
  }
  if (path === 'data/wow/playable-specialization/index') {
    return {
      status: 200,
      body: {
        character_specializations: [
          ...SEED_SPEC_TABLE.specs.map(({ id, name }) =>
            id === 253 ? { id, name: { en_US: name, de_DE: 'Tierherrschaft' } } : { id, name },
          ),
          { id: GEARWRIGHT.id, name: GEARWRIGHT.name },
          WITCH,
        ],
      },
    };
  }
  if (path === 'data/wow/playable-race/index') {
    return { status: 200, body: { races: RACES.map(({ id, name }) => ({ id, name })) } };
  }
  const race = /^data\/wow\/playable-race\/(\d+)$/.exec(path);
  if (race) {
    const found = RACES.find((entry) => entry.id === Number(race[1]));
    return found
      ? {
          status: 200,
          body: {
            id: found.id,
            faction: { type: found.faction },
            is_allied_race: found.allied,
            playable_classes: found.classIds.map((id) => ({ id })),
          },
        }
      : { status: 404, body: {} };
  }
  const record = /^data\/wow\/playable-specialization\/(\d+)$/.exec(path);
  if (record) {
    if (failSpecRecords) return { status: 500, body: {} };
    const id = Number(record[1]);
    if (id === GEARWRIGHT.id) {
      return {
        status: 200,
        body: {
          id,
          playable_class: { id: GEARWRIGHT.classId },
          role: { type: GEARWRIGHT.role },
          hero_talent_trees: [],
        },
      };
    }
    const seed = SEED_SPEC_TABLE.specs.find((spec) => spec.id === id);
    return seed
      ? {
          status: 200,
          body: {
            id,
            playable_class: { id: seed.classId },
            role: { type: BLIZZARD_ROLES[seed.role] },
            hero_talent_trees: id === 253 ? BEAST_MASTERY_HEROES : [],
          },
        }
      : { status: 404, body: {} };
  }
  if (path === 'data/wow/journal-expansion/index') {
    return { status: 200, body: { tiers: TIERS.map(({ id, name }) => ({ id, name })) } };
  }
  const tier = /^data\/wow\/journal-expansion\/(\d+)$/.exec(path);
  if (tier) {
    const found = TIERS.find((entry) => entry.id === Number(tier[1]));
    return found
      ? {
          status: 200,
          body: { id: found.id, dungeons: found.instances.map((id) => ({ id })), raids: [] },
        }
      : { status: 404, body: {} };
  }
  const instance = /^data\/wow\/journal-instance\/(\d+)$/.exec(path);
  if (instance) {
    const home = INSTANCE_HOMES[Number(instance[1])];
    return home
      ? { status: 200, body: { id: Number(instance[1]), expansion: { id: home } } }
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

async function get(path: string): Promise<{ status: number; body: Json }> {
  const response = await fetch(`${app.url}${path}`, {
    headers: { authorization: `Bearer ${token}` },
  });
  return { status: response.status, body: (await response.json()) as Json };
}

const claimKey = () => app.app.get(RedisService).key('job', 'specs', 'lock');
const doneKey = () => app.app.get(RedisService).key('job', 'specs', 'done');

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
  useRaceIds({});
  usePlayableData(null);
  await drop?.();
  await resetRedis(app);
  await app?.close();
});

beforeEach(async () => {
  useSpecTable(SEED_SPEC_TABLE);
  useRaceIds({});
  usePlayableData(null);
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

    // Four indexes, every spec's and race's record, every journal tier, and the
    // instances that tell expansions from "Current Season": 100 and 300 for it
    // (shared with Classic and Midnight), 301 for Midnight, 200 for The War Within.
    expect(pass).toEqual({
      classes: 14,
      specs: 41,
      beyondSeed: ['tinker-gearwright'],
      unreleased: 1,
      newRaces: ['Ethereal', 'Kobold'],
      races: RACES.length,
      expansions: 4,
      requests: 4 + SEED_SPEC_TABLE.specs.length + 2 + RACES.length + TIERS.length + 4,
    });
    expect(raceIdOf('Ethereal', 'alliance')).toBe(95);
    expect(raceIdOf('Kobold', 'Horde')).toBe(97);
    expect(raceIdOf('Kobold', 'alliance')).toBe(96);
    // The seed's races are never replaced.
    expect(raceIdOf('Pandaren', 'horde')).toBe(26);
    expect(Object.keys(SEED_RACE_IDS)).not.toContain('Kobold');
    expect(blizzard().map((r) => r.path.replace(/^\/blizzard\/\w+\//, ''))).toEqual(
      expect.arrayContaining([
        'data/wow/playable-specialization/1499',
        'data/wow/playable-specialization/1496',
      ]),
    );
    expect(specSlugOf(GEARWRIGHT.id)).toBe('gearwright');

    expect((await board('class=tinker&spec=gearwright')).status).toBe(200);
    // Its class is the one Blizzard's spec record names: no other class takes it.
    expect((await board('class=mage&spec=gearwright')).status).toBe(400);
    expect((await board('class=tinker&spec=fire')).status).toBe(400);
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

    // Another replica, still on spirit-link's list and the seed's races.
    useSpecTable(SEED_SPEC_TABLE);
    useRaceIds({});
    expect(raceIdOf('Ethereal', null)).toBeNull();
    expect(specSlugOf(GEARWRIGHT.id)).toBeNull();

    usePlayableData(null);
    expect((await get('/races')).status).toBe(503);

    expect(await job.check()).toBeNull();
    expect(blizzard()).toHaveLength(0);
    expect(specSlugOf(GEARWRIGHT.id)).toBe('gearwright');
    expect((await get('/races')).status).toBe(200);
    expect(raceIdOf('Ethereal', null)).toBe(95);
    expect(await app.app.get(CacheService).get(SPECS_CACHE_KEY)).toMatchObject({
      classes: expect.arrayContaining([{ id: 14, slug: 'tinker', name: 'Tinker' }]),
    });
  });

  it('gives the claim up when Blizzard fails, keeping the table it had', async () => {
    failSpecRecords = true;

    await expect(app.app.get(SpecsJob).check()).rejects.toThrow();

    expect(await app.app.get(RedisService).client.exists(claimKey())).toBe(0);
    expect(await app.app.get(RedisService).client.exists(doneKey())).toBe(0);
    expect(await app.app.get(CacheService).get(SPECS_CACHE_KEY)).toBeNull();
    expect(specSlugOf(GEARWRIGHT.id)).toBeNull();
    expect(specSlugOf(1480)).toBe('devourer');
  });
});

describe('GET /classes-and-specs', () => {
  const pairsOf = (body: Json) =>
    body.classes.flatMap((cls: Json) => cls.specs.map((spec: Json) => [cls.slug, spec.slug]));

  it('lists exactly what the filters accept, in English, before the first read', async () => {
    const { status, body } = await get('/classes-and-specs');

    expect(status).toBe(200);
    expect(body.builtAt).toBeNull();
    expect(body.classes).toHaveLength(SEED_SPEC_TABLE.classes.length);
    expect(pairsOf(body)).toHaveLength(allSpecs().length);
    const hunter = body.classes.find((cls: Json) => cls.slug === 'hunter');
    expect(hunter).toMatchObject({ id: 3, name: 'Hunter' });
    expect(hunter.specs.find((spec: Json) => spec.id === 253)).toEqual({
      id: 253,
      slug: 'beastmastery',
      name: 'Beast Mastery',
      role: 'dps',
      subRole: 'ranged',
      heroTalents: [],
    });
  });

  it("after a pass: Blizzard's classes and specs, each spec's hero trees, in the language asked", async () => {
    await app.app.get(SpecsJob).check();

    const { status, body } = await get('/classes-and-specs?locale=de-de');

    expect(status).toBe(200);
    expect(body).toMatchObject({ locale: 'de_DE', builtAt: expect.any(String) });
    // The list and validation agree, pair for pair.
    expect(pairsOf(body)).toHaveLength(allSpecs().length);
    for (const [cls, spec] of pairsOf(body))
      expect(isSpecOf(cls, spec), `${cls}-${spec}`).toBe(true);

    const hunter = body.classes.find((cls: Json) => cls.slug === 'hunter');
    expect(hunter.name).toBe('Jäger');
    expect(hunter.specs.find((spec: Json) => spec.id === 253)).toMatchObject({
      name: 'Tierherrschaft',
      heroTalents: [
        { id: 43, name: 'Rudelführer' },
        { id: 44, name: 'Dunkle Waldläuferin' },
      ],
    });
    // Untranslated: English.
    expect(body.classes.find((cls: Json) => cls.slug === 'mage').name).toBe('Mage');
    // A class and spec Blizzard added; Witch, unreleased, is not listed.
    expect(body.classes.find((cls: Json) => cls.slug === 'tinker')).toEqual({
      id: TINKER.id,
      slug: 'tinker',
      name: 'Tinker',
      specs: [
        {
          id: GEARWRIGHT.id,
          slug: 'gearwright',
          name: 'Gearwright',
          role: 'dps',
          subRole: null,
          heroTalents: [],
        },
      ],
    });
  });

  it('400 for an unknown locale, 401 without a token', async () => {
    expect((await get('/classes-and-specs?locale=xx_XX')).status).toBe(400);
    expect((await fetch(`${app.url}/classes-and-specs`)).status).toBe(401);
  });
});

describe('GET /races', () => {
  it('503 before the first read from Blizzard', async () => {
    expect((await get('/races')).status).toBe(503);
  });

  it('every race by id, with faction, allied flag and released classes only', async () => {
    await app.app.get(SpecsJob).check();

    const { status, body } = await get('/races?locale=de_DE');

    expect(status).toBe(200);
    expect(body.races.map((race: Json) => race.id)).toEqual([1, 25, 26, 95, 96, 97, 98]);
    expect(body.races[0]).toEqual({
      id: 1,
      name: 'Mensch',
      faction: 'alliance',
      isAlliedRace: false,
      // Class 99, which Blizzard has not released, is left out.
      classIds: [1, 2, TINKER.id],
    });
    expect(body.races.find((race: Json) => race.id === 95)).toMatchObject({ isAlliedRace: true });
    expect(body.races.find((race: Json) => race.id === 98)).toMatchObject({
      name: 'Kobold',
      faction: 'neutral',
    });
  });
});

describe('GET /expansions', () => {
  it('503 before the first read from Blizzard', async () => {
    expect((await get('/expansions')).status).toBe(503);
  });

  it('the journal\'s expansions numbered as expansionId, newest first, without "Current Season"', async () => {
    await app.app.get(SpecsJob).check();

    const { status, body } = await get('/expansions?locale=ko_KR');

    expect(status).toBe(200);
    expect(body).toMatchObject({ locale: 'ko_KR', builtAt: expect.any(String) });
    expect(body.expansions).toEqual([
      // Announced, no instances yet: kept, untranslated.
      { id: 3, journalId: 520, name: 'The Last Titan' },
      { id: 2, journalId: 516, name: '한밤' },
      { id: 1, journalId: 514, name: '내부 전쟁' },
      { id: 0, journalId: 68, name: '오리지널' },
    ]);
  });
});
