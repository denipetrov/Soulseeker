import type { Db } from 'mongodb';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { BlizzardBudget } from '../src/common/quota/budgets.js';
import { CacheService } from '../src/redis/cache.service.js';
import { RedisService } from '../src/redis/redis.service.js';
import { usePvpTalentData } from '../src/specs/pvp-talents.js';
import type { RecordedRequest } from './support/fake-upstream.js';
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

const CHARACTER = '/blizzard/us/profile/wow/character/demon-soul/manongauz';
const KEY = 'pvp:character:us:demon-soul:manongauz';
const RATINGS_KEY = `${KEY}:ratings`;
const BRACKETS = ['3v3', 'shuffle-paladin-holy'];
/** Ratings: pvp-summary, statistics and one per bracket. */
const RATINGS_LOOKUP = 2 + BRACKETS.length;
/** Ratings, 3 lasting calls (media, achievements, achievement statistics), 3 per language. */
const FULL_LOOKUP = RATINGS_LOOKUP + 3 + 3;

const ref = (id: number, name: string) => ({ id, name });

/** Blizzard's answers for one character, by the path after the character. */
const PAYLOADS: Record<string, unknown> = {
  '': {
    id: 203724421,
    name: 'Manongauz',
    level: 90,
    race: ref(1, 'Human'),
    character_class: ref(2, 'Paladin'),
    active_spec: ref(65, 'Holy'),
    faction: { type: 'ALLIANCE', name: 'Alliance' },
    gender: { type: 'FEMALE', name: 'Female' },
    realm: { id: 1286, name: 'Demon Soul', slug: 'demon-soul' },
  },
  '/character-media': {
    assets: [{ key: 'main-raw', value: 'https://render/203724421-main-raw.png' }],
  },
  '/pvp-summary': {
    brackets: BRACKETS.map((bracket) => ({
      href: `https://us.api.blizzard.com${CHARACTER}/pvp-bracket/${bracket}?namespace=profile-us`,
    })),
    honor_level: 1991,
  },
  '/pvp-bracket/3v3': {
    bracket: { id: 1, type: 'ARENA_3v3' },
    rating: 2100,
    season: { id: 42 },
    season_match_statistics: { played: 10, won: 6, lost: 4 },
  },
  '/pvp-bracket/shuffle-paladin-holy': {
    bracket: { id: 6, type: 'SHUFFLE' },
    rating: 2729,
    season: { id: 42 },
    season_match_statistics: { played: 29, won: 28, lost: 1 },
    season_round_statistics: { played: 174, won: 130, lost: 44 },
    specialization: ref(65, 'Holy'),
  },
  '/statistics': { mastery: { value: 64.9, rating_normalized: 1208 } },
  '/specializations': {
    active_specialization: ref(65, 'Holy'),
    specializations: [
      {
        specialization: ref(65, 'Holy'),
        loadouts: [{ is_active: true, talent_loadout_code: 'CODE' }],
        // Out of slot order, one empty: sent sorted, the empty one left out.
        pvp_talent_slots: [
          {
            slot_number: 3,
            selected: {
              talent: ref(5674, 'Spellwarding'),
              spell_tooltip: { spell: ref(199452, 'Spellwarding'), description: 'Text' },
            },
          },
          { slot_number: 2 },
          { slot_number: 1, selected: { talent: ref(5553, 'Ultimate Sacrifice') } },
        ],
      },
    ],
  },
  '/equipment': {
    equipped_items: [
      { item: { id: 1 }, slot: { type: 'HEAD', name: 'Head' } },
      {
        item: { id: 2 },
        slot: { type: 'WRIST', name: 'Wrist' },
        bonus_list: [13621, 8960],
        spells: [{ spell: ref(1283697, 'Darkmoon Sigil'), description: 'Text' }],
      },
    ],
  },
  '/achievements/statistics': {
    categories: [
      {
        sub_categories: [
          {
            statistics: [
              { id: 370, quantity: 2923 },
              { id: 595, quantity: 3486 },
            ],
          },
        ],
      },
    ],
  },
  '/achievements': {
    achievements: [
      {
        id: 62929,
        achievement: ref(62929, 'Duelist: Midnight Season 2'),
        criteria: { is_completed: true },
        completed_timestamp: Date.parse('2026-08-20T10:00:00Z'),
      },
      {
        id: 61179,
        achievement: ref(61179, 'Galactic Legend: Midnight Season 1'),
        criteria: { is_completed: false },
        completed_timestamp: Date.parse('2026-08-25T10:00:00Z'),
      },
    ],
  },
};

const blizzard = () => app.upstream.requestsTo('/blizzard');
const syncs = () => app.upstream.requestsTo('/rankwarden/characters/sync');

async function lookup(
  query = '',
  on: { url: string; token: string } = { url: app.url, token },
): Promise<{ status: number; body: Json; headers: Headers }> {
  const response = await fetch(
    `${on.url}/pvp/character?region=us&realmSlug=demon-soul&characterName=Manongauz${query}`,
    { headers: { authorization: `Bearer ${on.token}` } },
  );

  return {
    status: response.status,
    body: (await response.json()) as Json,
    headers: response.headers,
  };
}

/** Waits for the push Rankwarden gets after the response has gone. */
async function syncPosted(count = 1): Promise<RecordedRequest[]> {
  for (let i = 0; i < 100 && syncs().length < count; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }

  return syncs();
}

const ENV = {
  RATE_LIMIT_API_PER_MINUTE: '1000',
  BLIZZARD_HOURLY_LIMIT: '40',
  BLIZZARD_PER_SECOND_LIMIT: '40',
  BLIZZARD_UTILISATION: '1',
  BLIZZARD_RETRY_LIMIT: '0',
  // A held sync must not hold the page: the inline wait is short here, and
  // a busy Rankwarden's background retries quick.
  RANKWARDEN_SYNC_INLINE_TIMEOUT_MS: '300',
  RANKWARDEN_SYNC_RETRY_BASE_MS: '20',
  // With PVP_CHARACTER_MAX_CONCURRENT_LOADS at 4: a fifth load waits, a sixth is refused.
  PVP_CHARACTER_MAX_WAITING_LOADS: '1',
};

beforeAll(async () => {
  app = await bootTestApp({ env: ENV });
  ({ db, drop } = await openTestDatabase(app.dbName));

  await db.collection('season_state').insertMany([
    {
      region: 'us',
      seasonId: 42,
      name: 'Season 42',
      startsAt: new Date('2026-08-18T15:00:00Z'),
      endsAt: null,
    },
    // Alts may be in another region of the same account.
    { region: 'eu', seasonId: 42, name: 'Season 42', startsAt: new Date('2026-08-19T07:00:00Z') },
  ]);
  // Read once and held for a minute by `CurrentSeasons`: set before any lookup.
  await db.collection('mplus_season_state').insertOne({ region: 'us', season: 'season-mn-2' });
  // Rankwarden's, as on its side: partial, so only linked characters are in it.
  await db
    .collection('characters')
    .createIndex(
      { accountId: 1 },
      { name: 'character_account', partialFilterExpression: { accountId: { $gt: '' } } },
    );
  // Rankwarden's record of the character this season: the rank on 3v3 only.
  await db.collection('characters').insertOne({
    seasonId: 42,
    region: 'us',
    characterId: 203724421,
    characterName: 'Manongauz',
    realmSlug: 'demon-soul',
    brackets: { '3v3': { rank: 119, rating: 2093, played: 10, won: 5, lost: 5 } },
  });
  await db.collection('archive_seasons').insertOne({
    region: 'us',
    seasonId: 41,
    name: 'Season 41',
    startsAt: new Date('2026-03-17T15:00:00Z'),
    endsAt: new Date('2026-08-11T15:00:00Z'),
    rewards: [
      {
        bracket: 'shuffle-paladin-holy',
        faction: null,
        ratingCutoff: 2900,
        title: 'Galactic Legend: Midnight Season 1',
        achievementId: 61179,
        specialization: ref(65, 'Holy'),
      },
    ],
  });
});

afterAll(async () => {
  await drop?.();
  await resetRedis(app);
  await app?.close();
});

beforeEach(async () => {
  await resetRedis(app);
  app.upstream.reset();
  app.upstream.route((request) => {
    if (request.path === '/rankwarden/characters/sync') return { status: 200, body: {} };
    if (!request.path.startsWith('/blizzard')) return undefined;
    // Every endpoint of a character Blizzard does not have is a 404.
    if (!request.path.startsWith(`${CHARACTER}/`) && request.path !== CHARACTER) {
      return { status: 404, body: {} };
    }

    const body = PAYLOADS[request.path.slice(CHARACTER.length)];
    return body === undefined ? { status: 404, body: {} } : { status: 200, body };
  });
  token = (await anonymousTokens(app)).access_token;
});

describe('GET /pvp/character', () => {
  it('builds the page from Blizzard, then serves it from the cache', async () => {
    const first = await lookup();

    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({
      region: 'us',
      locale: 'en_US',
      seasonId: 42,
      character: { id: 203724421, faction: 'alliance', class: { name: 'Paladin' } },
      media: { mainRaw: 'https://render/203724421-main-raw.png', avatar: null },
      honor: { level: 1991 },
      statistics: { mastery: { value: 64.9, rating: 1208 } },
      stale: false,
    });
    expect(first.body.brackets.map((b: Json) => [b.bracket, b.rank])).toEqual([
      ['3v3', 119],
      ['shuffle-paladin-holy', null],
    ]);
    expect(first.body.highestRatings).toEqual({ '2v2': 2923, '3v3': 3486, '5v5': null });
    expect(first.body.pvpHistory).toMatchObject([
      { achievementId: 61179, tier: 'rank-one', seasonId: 41, earnedByThisCharacter: false },
      { achievementId: 62929, tier: 'duelist', seasonId: 42, earnedByThisCharacter: true },
    ]);
    expect(blizzard()).toHaveLength(FULL_LOOKUP);
    expect(blizzard().every((request) => request.query.get('locale') === 'en_US')).toBe(true);

    const second = await lookup();

    expect(second.body).toEqual(first.body);
    expect(blizzard()).toHaveLength(FULL_LOOKUP);
  });

  it('adds each PvP talent icon and each embellishment as it serves the page', async () => {
    const first = (await lookup()).body;
    expect(first.equipment.items.map((item: Json) => item.embellishment)).toEqual([
      null,
      { spellId: 1283697, name: 'Darkmoon Sigil' },
    ]);
    const icons = (body: Json) =>
      body.specializations.specializations[0].pvpTalentSlots.map((slot: Json) => [
        slot.slotNumber,
        slot.iconUrl,
      ]);
    expect(icons(first).every(([, icon]: [number, string | null]) => icon === null)).toBe(true);

    usePvpTalentData({
      builtAt: '2026-12-19T00:00:00.000Z',
      // Slot 1 names no spell: found by its talent.
      talents: { 5553: { name: { en_US: 'Ultimate Sacrifice' }, spellId: 199450 } },
      icons: { 199450: 'https://render/sacrifice.jpg', 199452: 'https://render/ward.jpg' },
    });
    try {
      // The page is cached by now.
      expect(Object.fromEntries(icons((await lookup()).body))).toMatchObject({
        1: 'https://render/sacrifice.jpg',
        3: 'https://render/ward.jpg',
      });
      expect(blizzard()).toHaveLength(FULL_LOOKUP);
    } finally {
      usePvpTalentData(null);
    }
  });

  it('loads a page asked twice at once on one replica once, and syncs it once', async () => {
    const [a, b] = await Promise.all([lookup(), lookup()]);

    expect([a.status, b.status]).toEqual([200, 200]);
    expect(a.body.brackets).toEqual(b.body.brackets);
    expect(blizzard()).toHaveLength(FULL_LOOKUP);
    await syncPosted(1);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(syncs()).toHaveLength(1);
  });

  it('loads a new page asked on two replicas at once once, and syncs it once', async () => {
    // A second replica: the same upstream, database and Redis prefix.
    const replica = await bootTestApp({ env: ENV, upstream: app.upstream });
    try {
      const other = { url: replica.url, token: (await anonymousTokens(replica)).access_token };
      // Slow enough that both requests are in flight together.
      app.upstream.route(async (request) => {
        if (request.path !== CHARACTER) return undefined;
        await new Promise((resolve) => setTimeout(resolve, 200));
        return { status: 200, body: PAYLOADS[''] };
      });

      const [a, b] = await Promise.all([lookup(), lookup('', other)]);

      expect([a.status, b.status]).toEqual([200, 200]);
      expect(b.body.character).toEqual(a.body.character);
      expect(b.body.brackets.map((x: Json) => x.rating)).toEqual(
        a.body.brackets.map((x: Json) => x.rating),
      );
      expect(blizzard()).toHaveLength(FULL_LOOKUP);
      await syncPosted(1);
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(syncs()).toHaveLength(1);
    } finally {
      await replica.close();
    }
  });

  it('reads each previous rating after its own sync, as the sync left it', async () => {
    await db
      .collection('characters')
      .updateOne(
        { characterId: 203724421 },
        { $set: { 'brackets.3v3.rating': 2093, 'brackets.3v3.previousRating': 2050 } },
      );
    // The fake Rankwarden does what the real one does on a sync, before it
    // answers: the stored rating becomes the previous one.
    app.upstream.route(async (request) => {
      if (request.path !== '/rankwarden/characters/sync') return undefined;
      await db
        .collection('characters')
        .updateOne(
          { characterId: 203724421 },
          { $set: { 'brackets.3v3.previousRating': 2093, 'brackets.3v3.rating': 2100 } },
        );
      return { status: 200, body: {} };
    });

    const { body } = await lookup();

    // 2093 only if read after the sync: before it, the stored value was 2050.
    expect(body.brackets.map((b: Json) => [b.bracket, b.rating, b.previousRating])).toEqual([
      ['3v3', 2100, 2093],
      // Not on Rankwarden's ladders yet: nothing stored to have been before.
      ['shuffle-paladin-holy', 2729, null],
    ]);
    expect(syncs()).toHaveLength(1);
  });

  it('still reads them on a cached page, with no sync', async () => {
    await lookup();
    app.upstream.requests.length = 0;
    await db
      .collection('characters')
      .updateOne({ characterId: 203724421 }, { $set: { 'brackets.3v3.previousRating': 1999 } });

    const { body } = await lookup();

    expect(syncs()).toHaveLength(0);
    expect(body.brackets[0]).toMatchObject({ bracket: '3v3', previousRating: 1999 });
  });

  describe('hasPvEData', () => {
    afterEach(async () => {
      await db.collection('mplus_characters').deleteMany({});
    });

    it('is true only while the character is on its region’s current Mythic+ board', async () => {
      expect((await lookup()).body.hasPvEData).toBe(false);

      // Another season, another realm: still no.
      await db.collection('mplus_characters').insertMany([
        { season: 'season-mn-1', region: 'us', key: 'us/demon-soul/manongauz' },
        { season: 'season-mn-2', region: 'us', key: 'us/illidan/manongauz' },
      ]);
      expect((await lookup()).body.hasPvEData).toBe(false);

      await db
        .collection('mplus_characters')
        .insertOne({ season: 'season-mn-2', region: 'us', key: 'us/demon-soul/manongauz' });
      // Read on every answer: the cached page sees it.
      expect((await lookup()).body.hasPvEData).toBe(true);
    });
  });

  describe('account and alts', () => {
    const ACCOUNT = 'q7Xk2mP9vR4sT1wY8zB3cD';
    const standing = (rating: number, played: number, previousRating: number | null = null) => ({
      rank: 500,
      rating,
      previousRating,
      played,
      won: played - 10,
      lost: 10,
      fetchedAt: new Date('2026-10-21T08:00:00Z'),
    });
    const alt = (
      region: string,
      characterId: number,
      characterName: string,
      extra: Record<string, unknown> = {},
    ) => ({
      seasonId: 42,
      region,
      characterId,
      characterName,
      realmSlug: 'demon-soul',
      faction: 'HORDE',
      accountId: ACCOUNT,
      brackets: {
        'shuffle-priest-discipline': standing(2500, 90, 2480),
        'shuffle-priest-holy': standing(1700, 30),
        '2v2': standing(1900, 122),
        blitz: standing(0, 0),
      },
      profile: {
        class: { id: 5, name: 'Priest' },
        spec: { id: 256, name: 'Discipline' },
        heroTalentTree: { id: 18, name: 'Oracle' },
        race: { id: 8, name: 'Troll' },
        level: 90,
        gender: 'FEMALE',
        realmName: 'Demon Soul',
        lastLoginAt: new Date('2026-12-08T20:00:00Z'),
      },
      ...extra,
    });

    afterEach(async () => {
      await db.collection('characters').deleteMany({ characterId: { $ne: 203724421 } });
      await db
        .collection('characters')
        .updateOne({ characterId: 203724421 }, { $unset: { accountId: '' } });
      await db.collection('hidden_entries').deleteMany({});
    });

    it('names the account, and lists its characters on a current ladder, in full', async () => {
      await db
        .collection('characters')
        .updateOne({ characterId: 203724421 }, { $set: { accountId: ACCOUNT } });
      await db.collection('characters').insertMany([
        alt('us', 1001, 'Healbot'),
        alt('eu', 1001, 'Euroalt', {
          brackets: { '3v3': standing(2700, 50) },
          profile: undefined,
          profileStatus: 'missing',
        }),
        // A past season, another account, a hidden player: none of them.
        alt('us', 1002, 'Oldalt', { seasonId: 41 }),
        alt('us', 1003, 'Stranger', { accountId: 'zzzzzzzzzzzzzzzzzzzzzz' }),
        alt('us', 1004, 'Hiddenalt'),
      ]);
      await db
        .collection('hidden_entries')
        .insertOne({ kind: 'character', key: 'us/demon-soul/hiddenalt' });

      const { body } = await lookup();

      expect(body.accountId).toBe(ACCOUNT);
      // The page's own character first, then the best rating.
      expect(body.alts.map((a: Json) => [a.characterName, a.region, a.current])).toEqual([
        ['Manongauz', 'us', true],
        ['Euroalt', 'eu', false],
        ['Healbot', 'us', false],
      ]);
      expect(body.alts[1]).toEqual({
        region: 'eu',
        characterId: 1001,
        characterName: 'Euroalt',
        realmSlug: 'demon-soul',
        realmName: null,
        current: false,
        faction: 'horde',
        level: null,
        gender: null,
        class: null,
        classId: null,
        spec: null,
        specId: null,
        heroTalents: null,
        heroTalentId: null,
        race: null,
        raceId: null,
        lastLoginAt: null,
        // Blizzard answered 404 for it at Rankwarden's last look: the front end marks it.
        profileStatus: 'missing',
        brackets: [expect.objectContaining({ bracket: '3v3', family: '3v3', rating: 2700 })],
      });
      // Every ladder by family, best first within one; a 0 rating is no ladder.
      const fetchedAt = '2026-10-21T08:00:00.000Z';
      expect(body.alts[2]).toEqual({
        region: 'us',
        characterId: 1001,
        characterName: 'Healbot',
        realmSlug: 'demon-soul',
        realmName: 'Demon Soul',
        current: false,
        faction: 'horde',
        level: 90,
        gender: 'female',
        class: 'priest',
        classId: 5,
        spec: 'discipline',
        specId: 256,
        heroTalents: 'Oracle',
        heroTalentId: 18,
        race: 'Troll',
        raceId: 8,
        lastLoginAt: '2026-12-08T20:00:00.000Z',
        profileStatus: null,
        brackets: [
          {
            bracket: '2v2',
            family: '2v2',
            class: null,
            spec: null,
            specId: null,
            rating: 1900,
            previousRating: null,
            rank: 500,
            played: 122,
            won: 112,
            lost: 10,
            fetchedAt,
          },
          {
            bracket: 'shuffle-priest-discipline',
            family: 'shuffle',
            class: 'priest',
            spec: 'discipline',
            specId: 256,
            rating: 2500,
            previousRating: 2480,
            rank: 500,
            played: 90,
            won: 80,
            lost: 10,
            fetchedAt,
          },
          expect.objectContaining({ bracket: 'shuffle-priest-holy', specId: 257, rating: 1700 }),
        ],
      });
    });

    it('answers an account with no other character with the character alone', async () => {
      await db
        .collection('characters')
        .updateOne({ characterId: 203724421 }, { $set: { accountId: ACCOUNT } });

      const { body } = await lookup();

      expect(body.accountId).toBe(ACCOUNT);
      expect(body.alts).toEqual([
        expect.objectContaining({ characterName: 'Manongauz', current: true }),
      ]);
    });

    it('sends no alts for a character linked to no account', async () => {
      await db.collection('characters').insertOne(alt('us', 1001, 'Healbot'));

      const { body } = await lookup();

      expect(body.accountId).toBeNull();
      expect(body).not.toHaveProperty('alts');
    });
  });

  it('answers at once when Rankwarden is busy, and retries the sync after', async () => {
    let calls = 0;
    app.upstream.route((request) => {
      if (request.path !== '/rankwarden/characters/sync') return undefined;
      calls += 1;
      return calls === 1 ? { status: 409, body: {} } : { status: 200, body: {} };
    });

    const { status } = await lookup();

    expect(status).toBe(200);
    // The answer waited for one attempt only; the retry follows on its own.
    expect(await syncPosted(2)).toHaveLength(2);
  });

  it('answers within the inline wait when Rankwarden hangs, without a second sync', async () => {
    app.upstream.route(async (request) => {
      if (request.path !== '/rankwarden/characters/sync') return undefined;
      await new Promise((resolve) => setTimeout(resolve, 2_000));
      return { status: 200, body: {} };
    });

    const started = Date.now();
    const { status } = await lookup();

    expect(status).toBe(200);
    expect(Date.now() - started).toBeLessThan(1_500);
    // A timeout may still land: it is not sent again.
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(syncs()).toHaveLength(1);
  });

  it('pushes every ladder to Rankwarden, without a rank', async () => {
    await lookup();

    const [push] = await syncPosted();
    expect(push?.body).toMatchObject({
      seasonId: 42,
      region: 'us',
      characterId: 203724421,
      realmId: 1286,
      faction: 'ALLIANCE',
      brackets: {
        '3v3': { rating: 2100, played: 10, won: 6, lost: 4 },
        // Rounds, as Rankwarden's sweep stores Solo Shuffle.
        'shuffle-paladin-holy': { rating: 2729, played: 174, won: 130, lost: 44 },
      },
      profile: { class: ref(2, 'Paladin'), gender: 'FEMALE', realmName: 'Demon Soul' },
    });
    expect((push?.body as Json).brackets['3v3']).not.toHaveProperty('rank');
    // Always sent: Rankwarden would store a missing list as empty.
    expect((push?.body as Json).profile.talentLoadouts).toEqual([
      {
        spec: ref(65, 'Holy'),
        talentLoadoutCode: 'CODE',
        heroTalentTree: null,
        pvpTalents: [
          { slot: 1, id: 5553, name: 'Ultimate Sacrifice', spellId: null },
          { slot: 3, id: 5674, name: 'Spellwarding', spellId: 199452 },
        ],
      },
    ]);
  });

  it('fetches only the translated part for a second language', async () => {
    await lookup();
    await syncPosted();
    app.upstream.requests.length = 0;

    const german = await lookup('&locale=de_DE');

    expect(german.body.locale).toBe('de_DE');
    expect(
      blizzard()
        .map((request) => request.path.slice(CHARACTER.length))
        .sort(),
    ).toEqual(['', '/equipment', '/specializations']);
    expect(blizzard().every((request) => request.query.get('locale') === 'de_DE')).toBe(true);
    // The ratings were not fetched again, so there is nothing new to push.
    expect(syncs()).toHaveLength(0);
  });

  it('honours forceRefresh once per cooldown', async () => {
    await lookup();
    expect(blizzard()).toHaveLength(FULL_LOOKUP);

    await lookup('&forceRefresh=true');
    expect(blizzard()).toHaveLength(2 * FULL_LOOKUP);

    await lookup('&forceRefresh=true');
    expect(blizzard()).toHaveLength(2 * FULL_LOOKUP);
  });

  describe('a character Blizzard does not have', () => {
    const nobody = (query = '') =>
      fetch(
        `${app.url}/pvp/character?region=us&realmSlug=demon-soul&characterName=Nobody${query}`,
        {
          headers: { authorization: `Bearer ${token}` },
        },
      );

    it('answers 404 after asking for the profile alone, and caches no page', async () => {
      const response = await nobody();

      expect(response.status).toBe(404);
      expect(blizzard().map((request) => request.path)).toEqual([
        '/blizzard/us/profile/wow/character/demon-soul/nobody',
      ]);
      const cache = app.app.get(CacheService);
      expect(await cache.get('pvp:character:us:demon-soul:nobody:ratings')).toBeNull();
      expect(await cache.get('pvp:character:us:demon-soul:nobody:locale:en_US')).toBeNull();
    });

    it('answers 404 again without asking Blizzard, until forceRefresh asks', async () => {
      await nobody();
      // Past SharedFlight's own 10-second memory of the miss.
      const redis = app.app.get(RedisService);
      await redis.client.del(
        redis.key('flight-none', 'pvp:character:us:demon-soul:nobody:ratings:lasting:locale:en_US'),
      );
      app.upstream.requests.length = 0;

      expect((await nobody()).status).toBe(404);
      expect(blizzard()).toHaveLength(0);

      expect((await nobody('&forceRefresh=true')).status).toBe(404);
      expect(blizzard()).toHaveLength(1);
    });
  });

  it('refreshes ratings and language within a day without the lasting part', async () => {
    await lookup();
    await syncPosted();
    const cache = app.app.get(CacheService);
    for (const key of [RATINGS_KEY, `${KEY}:locale:en_US`]) {
      const part = (await cache.get<Json>(key))!;
      await cache.set(key, {
        ...part,
        fetchedAt: new Date(Date.now() - 7 * 3_600_000).toISOString(),
      });
    }
    app.upstream.requests.length = 0;

    const response = await lookup();

    expect(response.status).toBe(200);
    const asked = blizzard().map((request) => request.path.slice(CHARACTER.length));
    expect(asked).toHaveLength(RATINGS_LOOKUP + 3);
    expect(asked).not.toContain('/achievements');
    expect(asked).not.toContain('/character-media');
    // Still the whole page: the history and render come from the kept lasting part.
    expect(response.body.pvpHistory).not.toHaveLength(0);
    expect(response.body.media.mainRaw).toBe('https://render/203724421-main-raw.png');
    // Fresh ratings: pushed to Rankwarden (the first page's push was cleared above).
    expect(await syncPosted()).toHaveLength(1);
  });

  it('serves a page cached before the split as it was, without asking Blizzard', async () => {
    const first = await lookup();
    const cache = app.app.get(CacheService);
    const ratings = (await cache.get<Json>(RATINGS_KEY))!;
    const lasting = (await cache.get<Json>(`${KEY}:lasting`))!;
    await cache.set(`${KEY}:core`, { ...lasting, ...ratings });
    await cache.delete(RATINGS_KEY);
    await cache.delete(`${KEY}:lasting`);
    app.upstream.requests.length = 0;

    const again = await lookup();

    expect(blizzard()).toHaveLength(0);
    expect(again.body).toEqual(first.body);
  });

  it('answers 400 listing every missing identity field', async () => {
    const response = await fetch(`${app.url}/pvp/character?region=us`, {
      headers: { authorization: `Bearer ${token}` },
    });
    const body = (await response.json()) as Json;

    expect(response.status).toBe(400);
    expect(body.issues.map((issue: Json) => issue.path)).toEqual(['realmSlug', 'characterName']);
  });

  it('lets one uncached page past its concurrent loads wait for a slot, and refuses the next', async () => {
    // Every Blizzard answer held, so the first loads are still running when
    // the last request arrives.
    app.upstream.route(async (request) => {
      if (request.path.startsWith('/blizzard')) {
        await new Promise((resolve) => setTimeout(resolve, 300));
      }
      return undefined;
    });
    // PVP_CHARACTER_MAX_CONCURRENT_LOADS (4) loads, one waiting, one too many.
    const names = ['Alpha', 'Bravo', 'Charlie', 'Delta', 'Echo', 'Foxtrot'];

    const responses = await Promise.all(
      names.map((name) =>
        fetch(`${app.url}/pvp/character?region=us&realmSlug=demon-soul&characterName=${name}`, {
          headers: { authorization: `Bearer ${token}` },
        }),
      ),
    );

    const refused = responses.filter((response) => response.status === 503);
    // The waiting one got the first slot that freed and loaded as usual.
    expect(responses.map((response) => response.status).sort()).toEqual([
      404, 404, 404, 404, 404, 503,
    ]);
    expect(refused[0]!.headers.get('retry-after')).toBe('10');
    // The refused page cost nothing upstream.
    const asked = new Set(blizzard().map((request) => request.path.split('/')[7]));
    expect(asked.size).toBe(5);
  });

  describe('with the Blizzard budget spent', () => {
    async function spendBudget(): Promise<void> {
      const budget = app.app.get(BlizzardBudget);
      for (;;) {
        try {
          await budget.acquire();
        } catch {
          return;
        }
      }
    }

    it('serves the expired page, marked stale', async () => {
      await lookup();
      const cache = app.app.get(CacheService);
      const ratings = (await cache.get<Json>(RATINGS_KEY))!;
      await cache.set(RATINGS_KEY, { ...ratings, fetchedAt: '2026-01-01T00:00:00.000Z' });

      await spendBudget();
      app.upstream.requests.length = 0;
      const response = await lookup();

      expect(response.status).toBe(200);
      expect(response.body).toMatchObject({ stale: true, fetchedAt: '2026-01-01T00:00:00.000Z' });
      expect(blizzard()).toHaveLength(0);
    });

    it('answers 503 with Retry-After when nothing is cached', async () => {
      await spendBudget();
      const response = await lookup();

      expect(response.status).toBe(503);
      expect(response.headers.get('retry-after')).toBe('60');
      expect(blizzard()).toHaveLength(0);
    });
  });
});
