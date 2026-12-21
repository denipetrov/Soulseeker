import { searchNameOf } from '@denipetrov/spirit-link/search';
import type { Db } from 'mongodb';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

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

const FETCHED = new Date('2026-12-14T21:03:11Z');
const UPDATED = new Date('2026-12-14T21:05:40Z');

/** A PvP character as Rankwarden stores it. */
const pvp = (
  region: string,
  realmSlug: string,
  characterName: string,
  extra: Record<string, unknown> = {},
) => ({
  seasonId: 42,
  region,
  characterId: Math.floor(Math.random() * 1e9),
  characterType: 'PvP',
  characterName,
  searchName: searchNameOf(characterName),
  realmId: 1,
  realmSlug,
  faction: 'HORDE',
  brackets: {},
  ratings: {},
  updatedAt: UPDATED,
  ...extra,
});

const mplus = (
  region: string,
  realmSlug: string,
  characterName: string,
  extra: Record<string, unknown> = {},
) => ({
  season: 'season-mn-2',
  region,
  key: `${region}/${realmSlug}/${characterName.normalize('NFC').toLowerCase()}`,
  realmSlug,
  nameKey: characterName.toLowerCase(),
  characterName,
  searchName: searchNameOf(characterName),
  characterType: 'M+',
  rioCharacterId: 184512177,
  realmId: 1,
  realmName: 'Area 52',
  faction: 'horde',
  profile: {
    classId: 7,
    className: 'Shaman',
    specId: 262,
    specName: 'Elemental',
    raceId: 2,
    raceName: 'Orc',
    level: 90,
    role: 'dps',
  },
  mythicScore: 3712.4,
  previousMythicScore: 3690.1,
  dungeonsCovered: 8,
  isFullyCovered: true,
  dungeonRuns: [],
  updatedAt: UPDATED,
  ...extra,
});

const guild = (id: number, name: string, region = 'eu', extra: Record<string, unknown> = {}) => ({
  id,
  name,
  searchName: searchNameOf(name),
  region,
  realm: { slug: 'tarren-mill', name: 'Tarren Mill' },
  faction: 'horde',
  logo: null,
  updatedAt: UPDATED,
  ...extra,
});

/** A guild on a raid board: the first boss pulled and killed. */
const ranked = (guildId: number, rank: number, regionRank: number | null = null) => ({
  rank,
  regionRank,
  guildId,
  encountersPulled: [
    {
      encounterId: 1,
      slug: 'first-boss',
      numPulls: 41,
      pullStartedAt: new Date('2026-08-13T18:00:00Z'),
      bestPercent: 0,
      isDefeated: true,
    },
  ],
  encountersDefeated: [
    {
      encounterId: 1,
      slug: 'first-boss',
      firstDefeated: new Date('2026-08-14T21:12:00Z'),
      lastDefeated: new Date('2026-08-14T21:12:00Z'),
    },
  ],
});

async function favorites(path: string, body?: unknown): Promise<{ status: number; body: Json }> {
  const response = await fetch(`${app.url}/${path}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify(body ?? {}),
  });

  return { status: response.status, body: (await response.json()) as Json };
}

/** `region/realm/name` as a request names it. */
const char = (key: string) => {
  const [region, realmSlug, characterName] = key.split('/');
  return { region, realmSlug, characterName };
};

beforeAll(async () => {
  app = await bootTestApp({ env: { RATE_LIMIT_API_PER_MINUTE: '1000' } });
  await resetRedis(app);
  ({ db, drop } = await openTestDatabase(app.dbName));

  // Read once and held for a minute by `CurrentSeasons`: set before any lookup.
  await db.collection('season_state').insertMany([
    { region: 'us', seasonId: 42 },
    { region: 'eu', seasonId: 42 },
  ]);
  await db.collection('mplus_season_state').insertMany([
    { region: 'us', season: 'season-mn-2' },
    { region: 'eu', season: 'season-mn-2' },
  ]);
  await db.collection('characters').createIndex({ searchName: 1 }, { name: 'character_search' });

  await db.collection('characters').insertMany([
    pvp('eu', 'kazzak', 'Lesauceboss', {
      characterId: 251718823,
      accountId: 'eVhNLWArAvfVdUrjitUSXJ',
      profileStatus: 'ok',
      brackets: {
        'shuffle-monk-windwalker': {
          rank: 3120,
          rating: 2240,
          previousRating: 2240,
          played: 90,
          won: 51,
          lost: 39,
          fetchedAt: FETCHED,
        },
        '2v2': {
          rank: 1532,
          rating: 2200,
          previousRating: 2184,
          played: 106,
          won: 61,
          lost: 45,
          fetchedAt: FETCHED,
        },
        // Played once, never rated: not shown.
        '3v3': { rank: 0, rating: 0, played: 1, won: 0, lost: 1, fetchedAt: FETCHED },
      },
      profile: {
        realmName: 'Kazzak',
        class: { id: 10, name: 'Monk' },
        spec: { id: 269, name: 'Windwalker' },
        heroTalentTree: { id: 66, name: 'Shado-Pan' },
        race: { id: 2, name: 'Orc' },
        level: 90,
        gender: 'MALE',
        guild: { id: 91360489, name: 'veow' },
        title: 'Duelist',
        averageItemLevel: 289,
        equippedItemLevel: 288,
        lastLoginAt: new Date('2026-12-08T12:18:07Z'),
        talentLoadouts: [],
      },
    }),
    // The same folded name on another realm: not the favorite.
    pvp('eu', 'draenor', 'Lesauceboss'),
    // A last season's copy only.
    pvp('us', 'area-52', 'Oldseason', { seasonId: 41 }),
    pvp('us', 'area-52', 'Hiddenpvp', { hidden: true }),
    // Not enriched yet: no profile.
    pvp('us', 'area-52', 'Bíbà', { characterId: 7 }),
  ]);

  await db
    .collection('mplus_characters')
    .createIndex({ season: 1, key: 1 }, { name: 'mplus_character_identity', unique: true });
  await db.collection('mplus_characters').insertMany([
    mplus('us', 'area-52', 'Skollcat', {
      accountId: 'q7Xk2mP9vR4sT1wY8zB3cD',
      dungeonRuns: [
        {
          dungeon: { id: 12660, name: 'Ara-Kara', slug: 'arakara', shortName: 'ARAK' },
          keystoneRunId: 9031244,
          mythicLevel: 18,
          score: 476.2,
          clearTimeMs: 1658000,
          timeRemainingMs: 142000,
          numChests: 1,
          completedAt: new Date('2026-12-12T20:41:09Z'),
          specId: 262,
          role: 'dps',
        },
      ],
    }),
    mplus('us', 'area-52', 'Lastseason', { season: 'season-mn-1' }),
    mplus('us', 'area-52', 'Hiddenmplus', { hidden: true }),
    mplus('eu', 'kazzak', 'Bíbà'),
  ]);

  await db
    .collection('guilds')
    .insertMany([
      guild(1047044, 'Echo'),
      guild(316123, 'Method'),
      guild(55, 'Unranked', 'us'),
      guild(66, 'Hidden Guild', 'eu', { hidden: true }),
    ]);
  await db.collection('raids').insertOne({
    id: 16915,
    slug: 'the-venomous-abyss',
    name: 'The Venomous Abyss',
    shortName: 'VA',
    icon: '8039569',
    expansionId: 11,
    starts: { us: new Date('2026-08-18T15:00:00Z') },
    ends: { us: null },
    encounters: [
      { id: 1, slug: 'first-boss', name: 'First Boss' },
      { id: 2, slug: 'second-boss', name: 'Second Boss' },
    ],
    guilds: {
      world: {
        mythic: [ranked(316123, 1, 1), ranked(1047044, 2, 1)],
        heroic: [ranked(1047044, 1, 1)],
      },
      // The region's board reaches further down: Method is only here on normal.
      eu: { mythic: [ranked(1047044, 1)], normal: [ranked(316123, 7)] },
    },
  });

  token = (await anonymousTokens(app)).access_token;
});

afterAll(async () => {
  await drop?.();
  await resetRedis(app);
  await app?.close();
});

describe('POST /pvp/favorites', () => {
  it('answers each character with its profile and every rated ladder, in the order asked', async () => {
    const { status, body } = await favorites('pvp/favorites', {
      characters: [
        'us/area-52/nobody',
        'EU/Kazzak/LESAUCEBOSS',
        'us/area-52/oldseason',
        'us/area-52/hiddenpvp',
        'us/area-52/Bíbà',
        // Asked twice: answered once.
        'eu/kazzak/lesauceboss',
      ].map(char),
    });

    expect(status).toBe(200);
    expect(body.notFound).toEqual([
      'us/area-52/nobody',
      'us/area-52/oldseason',
      'us/area-52/hiddenpvp',
    ]);
    expect(body.characters).toHaveLength(2);
    expect(body.characters[0]).toEqual({
      key: 'eu/kazzak/lesauceboss',
      seasonId: 42,
      region: 'eu',
      characterId: 251718823,
      characterName: 'Lesauceboss',
      realmSlug: 'kazzak',
      realmName: 'Kazzak',
      faction: 'horde',
      level: 90,
      gender: 'male',
      class: 'monk',
      classId: 10,
      spec: 'windwalker',
      specId: 269,
      heroTalents: 'Shado-Pan',
      heroTalentId: 66,
      race: 'Orc',
      raceId: 2,
      lastLoginAt: '2026-12-08T12:18:07.000Z',
      profileStatus: 'ok',
      brackets: [
        {
          bracket: '2v2',
          family: '2v2',
          class: null,
          spec: null,
          specId: null,
          rating: 2200,
          previousRating: 2184,
          rank: 1532,
          played: 106,
          won: 61,
          lost: 45,
          fetchedAt: FETCHED.toISOString(),
        },
        {
          bracket: 'shuffle-monk-windwalker',
          family: 'shuffle',
          class: 'monk',
          spec: 'windwalker',
          specId: 269,
          rating: 2240,
          previousRating: 2240,
          rank: 3120,
          played: 90,
          won: 51,
          lost: 39,
          fetchedAt: FETCHED.toISOString(),
        },
      ],
      accountId: 'eVhNLWArAvfVdUrjitUSXJ',
      guild: { id: 91360489, name: 'veow' },
      title: 'Duelist',
      averageItemLevel: 289,
      equippedItemLevel: 288,
      updatedAt: UPDATED.toISOString(),
    });
    // Not enriched: the profile fields null, found by its accented name.
    expect(body.characters[1]).toMatchObject({
      key: 'us/area-52/bíbà',
      characterId: 7,
      class: null,
      guild: null,
      title: null,
      accountId: null,
      brackets: [],
    });
  });

  it('answers an empty list with nothing', async () => {
    const { status, body } = await favorites('pvp/favorites');

    expect(status).toBe(200);
    expect(body).toEqual({ characters: [], notFound: [] });
  });

  it('refuses a malformed key, China, and more than fifty characters', async () => {
    const bad = async (characters: unknown) =>
      (await favorites('pvp/favorites', { characters })).status;

    expect(await bad([{ region: 'us', realmSlug: 'area-52' }])).toBe(400);
    expect(await bad([char('us/area-52/a1b')])).toBe(400);
    expect(await bad([char('cn/realm/name')])).toBe(400);
    expect(await bad('us/area-52/skollcat')).toBe(400);

    const many = Array.from(
      { length: 51 },
      (_, i) => `us/area-52/char${'abcdefgh'[i % 8]}${'abcdefgh'[Math.floor(i / 8)]}`,
    );
    expect(await bad(many.map(char))).toBe(400);
  });

  it('takes fifty characters with long realms and Korean names, which a URL could not', async () => {
    const realm = 'a'.repeat(30) + '-' + 'b'.repeat(30);
    // Twelve letters each, fifty different: ~108 bytes a name once URL-encoded.
    const names = Array.from(
      { length: 50 },
      (_, i) =>
        '가나다라마바사아자차' + '타파하거너더러머버서'[i % 10] + '가나다라마'[Math.floor(i / 10)],
    );
    const { status, body } = await favorites('pvp/favorites', {
      characters: names.map((characterName) => ({ region: 'kr', realmSlug: realm, characterName })),
    });

    expect(status).toBe(200);
    expect(body.notFound).toHaveLength(names.length);
  });

  it('is a POST: a GET is not found', async () => {
    const response = await fetch(`${app.url}/pvp/favorites`, {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(response.status).toBe(404);
  });
});

describe('POST /pve/favorites', () => {
  it('answers characters on the current Mythic+ board, in the order asked', async () => {
    const { status, body } = await favorites('pve/favorites', {
      characters: [
        'us/area-52/lastseason',
        'US/Area-52/Skollcat',
        'us/area-52/hiddenmplus',
        'eu/kazzak/BÍBÀ',
      ].map(char),
    });

    expect(status).toBe(200);
    expect(body.notFound).toEqual({
      characters: ['us/area-52/lastseason', 'us/area-52/hiddenmplus'],
      guilds: [],
    });
    expect(body.guilds).toEqual([]);
    expect(body.characters.map((c: Json) => c.key)).toEqual([
      'us/area-52/skollcat',
      'eu/kazzak/bíbà',
    ]);
    expect(body.characters[0]).toEqual({
      key: 'us/area-52/skollcat',
      region: 'us',
      characterName: 'Skollcat',
      realmSlug: 'area-52',
      realmName: 'Area 52',
      faction: 'horde',
      season: 'season-mn-2',
      mythicScore: 3712.4,
      previousMythicScore: 3690.1,
      dungeonsCovered: 8,
      isFullyCovered: true,
      profile: {
        classId: 7,
        className: 'Shaman',
        specId: 262,
        specName: 'Elemental',
        raceId: 2,
        raceName: 'Orc',
        level: 90,
        role: 'dps',
      },
      dungeonRuns: [
        {
          dungeon: { id: 12660, name: 'Ara-Kara', slug: 'arakara', shortName: 'ARAK' },
          keystoneRunId: 9031244,
          mythicLevel: 18,
          score: 476.2,
          clearTimeMs: 1658000,
          timeRemainingMs: 142000,
          numChests: 1,
          completedAt: '2026-12-12T20:41:09.000Z',
          specId: 262,
          role: 'dps',
        },
      ],
      accountId: 'q7Xk2mP9vR4sT1wY8zB3cD',
      rioCharacterId: 184512177,
      updatedAt: UPDATED.toISOString(),
    });
  });

  it('answers guilds with their standing on the current raid, in the order asked', async () => {
    const { status, body } = await favorites('pve/favorites', {
      guilds: [316123, 404, 1047044, 55, 66, 316123],
    });

    expect(status).toBe(200);
    expect(body.raid).toEqual({
      slug: 'the-venomous-abyss',
      name: 'The Venomous Abyss',
      icon: '8039569',
      encounters: [
        { id: 1, slug: 'first-boss', name: 'First Boss', iconUrl: null },
        { id: 2, slug: 'second-boss', name: 'Second Boss', iconUrl: null },
      ],
    });
    expect(body.notFound).toEqual({ characters: [], guilds: [404, 66] });
    expect(body.guilds.map((g: Json) => g.id)).toEqual([316123, 1047044, 55]);

    const [method, echo, unranked] = body.guilds;
    expect(echo).toEqual({
      id: 1047044,
      name: 'Echo',
      region: 'eu',
      realmSlug: 'tarren-mill',
      realmName: 'Tarren Mill',
      faction: 'horde',
      logo: null,
      progress: [
        {
          difficulty: 'mythic',
          bossesDefeated: 1,
          worldRank: 2,
          regionRank: 1,
          encountersPulled: [
            {
              encounterId: 1,
              slug: 'first-boss',
              numPulls: 41,
              pullStartedAt: '2026-08-13T18:00:00.000Z',
              bestPercent: 0,
              isDefeated: true,
            },
          ],
          encountersDefeated: [
            {
              encounterId: 1,
              slug: 'first-boss',
              firstDefeated: '2026-08-14T21:12:00.000Z',
              lastDefeated: '2026-08-14T21:12:00.000Z',
            },
          ],
        },
        // On the world board only: the region rank is the world board's.
        expect.objectContaining({ difficulty: 'heroic', worldRank: 1, regionRank: 1 }),
      ],
    });
    // On the world board for mythic, the region's alone for normal.
    expect(method.progress).toEqual([
      expect.objectContaining({ difficulty: 'mythic', worldRank: 1, regionRank: 1 }),
      expect.objectContaining({ difficulty: 'normal', worldRank: null, regionRank: 7 }),
    ]);
    expect(unranked.progress).toEqual([]);
  });

  it('answers both lists together, and nothing for none', async () => {
    const both = await favorites('pve/favorites', {
      characters: [char('us/area-52/skollcat')],
      guilds: [1047044],
    });
    expect(both.body.characters).toHaveLength(1);
    expect(both.body.guilds).toHaveLength(1);

    const none = await favorites('pve/favorites');
    expect(none.status).toBe(200);
    expect(none.body).toMatchObject({
      characters: [],
      guilds: [],
      notFound: { characters: [], guilds: [] },
    });
  });

  it('refuses a malformed key or guild id', async () => {
    const bad = async (body: unknown) => (await favorites('pve/favorites', body)).status;

    expect(await bad({ characters: [char('us/area-52/sk0ll')] })).toBe(400);
    expect(await bad({ guilds: [12, 'abc'] })).toBe(400);
    expect(await bad({ guilds: [-5] })).toBe(400);
    expect(await bad({ guilds: [1.5] })).toBe(400);
    expect(await bad({ guilds: Array.from({ length: 51 }, (_, i) => i + 1) })).toBe(400);
  });
});
