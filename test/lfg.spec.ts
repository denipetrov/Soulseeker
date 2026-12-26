import type { Db } from 'mongodb';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  anonymousTokens,
  bootTestApp,
  resetRedis,
  TEST_ORIGIN,
  type Json,
  type TestApp,
} from './support/app.js';
import {
  accountCharacter,
  battleNetEnv,
  logInAs,
  routeBattleNetUsers,
  type BattleNetUser,
} from './support/bnet.js';
import { accountLinkIdOf } from '../src/auth/bnet/account-link-id.js';
import { openTestDatabase } from './support/database.js';
import { createLfgIndexes, rankwardenLfgRoute } from './support/fake-rankwarden-lfg.js';
import { FakeUpstream, type RecordedRequest } from './support/fake-upstream.js';

const PRIEST = 5;
const ROGUE = 4;
const MAGE = 8;

const POSTER: BattleNetUser = {
  id: 1001,
  battletag: 'Poster#1111',
  characters: { eu: [accountCharacter(1, 'Healz', { classId: PRIEST })] },
};
const ROGUE_PLAYER: BattleNetUser = {
  id: 1002,
  battletag: 'Stabby#2222',
  characters: { eu: [accountCharacter(2, 'Stabby', { classId: ROGUE })] },
};
const MAGE_PLAYER: BattleNetUser = {
  id: 1003,
  battletag: 'Blinky#3333',
  characters: {
    eu: [accountCharacter(3, 'Blinky', { classId: MAGE, faction: 'ALLIANCE' })],
    us: [accountCharacter(4, 'Faraway', { classId: MAGE, realm: 'illidan', realmName: 'Illidan' })],
  },
};
const USERS = [POSTER, ROGUE_PLAYER, MAGE_PLAYER];
const ADMIN_KEY = 'test-admin-key-of-at-least-32-characters';
/** `battleNetEnv`'s secret: what listings know an account by. */
const accountIdOf = (user: BattleNetUser) =>
  accountLinkIdOf('test-account-link-secret-of-32-characters', user.id);

/** Blizzard's profile of each character: spec id, item level, guild. */
const PROFILES: Record<string, Json> = {
  // A gender on the profile wins over the account list's (FEMALE): it follows the barber.
  healz: { specId: 256, itemLevel: 712, guild: 'Example Guild', gender: 'MALE' },
  stabby: { specId: 261, itemLevel: 705, guild: null },
  blinky: { specId: 63, itemLevel: 690, guild: null },
};

let app: TestApp;
let upstream: FakeUpstream;
let db: Db;
let drop: () => Promise<void>;
let tokens: Record<number, string>;
let anonymous: string;
/** Raider.io answers 500 when set. */
let raiderIoDown: boolean;

const inHours = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();
const slots = () => [{ start: inHours(2), end: inHours(5) }];

function routeCharacters(): void {
  upstream.route((request: RecordedRequest) => {
    const blizzard =
      /^\/blizzard\/(\w+)\/profile\/wow\/character\/([\w-]+)\/([^/]+)(?:\/pvp-bracket\/(\w+))?$/.exec(
        request.path,
      );
    if (blizzard) {
      const [, , realm, name, bracket] = blizzard;
      const profile = PROFILES[decodeURIComponent(name)];
      if (!profile) return { status: 404 };
      if (bracket) {
        return {
          status: 200,
          body: { bracket: { id: 1, type: bracket.toUpperCase() }, rating: 2210 },
        };
      }
      return {
        status: 200,
        body: {
          id: 1,
          name: name[0].toUpperCase() + name.slice(1),
          level: 90,
          race: { id: 5, name: 'Undead' },
          character_class: { id: 5, name: 'Priest' },
          active_spec: { id: profile.specId, name: 'Spec' },
          realm: { id: 1084, name: 'Tarren Mill', slug: realm },
          equipped_item_level: profile.itemLevel,
          ...(profile.gender ? { gender: { type: profile.gender, name: 'Gender' } } : {}),
          ...(profile.guild
            ? { guild: { id: 9, name: profile.guild, realm: { slug: 'tarren-mill' } } }
            : {}),
        },
      };
    }
    if (request.path === '/raiderio/characters/profile') {
      if (raiderIoDown) return { status: 500 };
      const raid = /raid_progression:([\w-]+)/.exec(request.query.get('fields') ?? '')?.[1];
      return {
        status: 200,
        body: {
          name: request.query.get('name'),
          race: 'Undead',
          class: 'Priest',
          region: 'eu',
          realm: 'Tarren Mill',
          mythic_plus_scores_by_season: [
            {
              season: 'season-mn-1',
              scores: { all: 2750.5 },
              segments: { all: { color: '#a335ee' } },
            },
          ],
          ...(raid ? { raid_progression: { [raid]: { summary: '6/8 H' } } } : {}),
        },
      };
    }
    return undefined;
  });
}

async function call(
  method: string,
  path: string,
  token: string,
  body?: Json,
): Promise<{ status: number; body: Json }> {
  const response = await fetch(`${app.url}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      ...(body ? { 'content-type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  return { status: response.status, body: text ? (JSON.parse(text) as Json) : {} };
}

const as = (user: BattleNetUser) => tokens[user.id];
const healz = { region: 'eu', realmSlug: 'tarren-mill', characterName: 'Healz' };
const stabby = { region: 'eu', realmSlug: 'tarren-mill', characterName: 'Stabby' };
const blinky = { region: 'eu', realmSlug: 'tarren-mill', characterName: 'Blinky' };

const pvpListing = (extra: Json = {}) => ({
  type: 'pvp',
  character: healz,
  bracket: '2v2',
  roles: ['dps'],
  specs: [{ class: 'rogue' }],
  minRating: 1800,
  message: '  Disc LF rogue,\r\n\r\n\r\n\r\nchill games  ',
  discordUrl: 'https://discord.com/invite/abc123',
  language: 'EN',
  slots: slots(),
  ...extra,
});

async function post(listing: Json, user = POSTER): Promise<Json> {
  const { status, body } = await call('POST', '/lfg/listings', as(user), listing);
  expect(status, JSON.stringify(body)).toBe(201);
  return body;
}

beforeAll(async () => {
  upstream = new FakeUpstream();
  const fakeUrl = await upstream.start();
  app = await bootTestApp({
    upstream,
    env: {
      ...battleNetEnv(fakeUrl),
      RATE_LIMIT_API_PER_MINUTE: '1000',
      ADMIN_API_KEY: ADMIN_KEY,
    },
  });

  ({ db, drop } = await openTestDatabase(app.dbName));
  await createLfgIndexes(db);
  await db.collection('mplus_season_state').insertMany([
    { region: 'eu', season: 'season-mn-1' },
    { region: 'us', season: 'season-mn-1' },
  ]);
  await db.collection('mplus_seasons').insertOne({
    slug: 'season-mn-1',
    name: 'MN Season 1',
    shortName: 'MN1',
    expansionId: 11,
    blizzardSeasonId: 17,
    starts: { us: new Date('2026-03-03T15:00:00Z'), eu: new Date('2026-03-04T04:00:00Z') },
    ends: { us: null, eu: null },
    dungeonIds: [1],
  });
  await db.collection('mplus_dungeons').insertOne({
    id: 1,
    slug: 'murder-row',
    name: 'Murder Row',
    shortName: 'MR',
    challengeModeId: 1,
    keystoneTimerSeconds: 1800,
    expansionIds: [11],
  });
  await db.collection('raids').insertOne({
    id: 1300,
    slug: 'the-venomous-abyss',
    name: 'The Venomous Abyss',
    shortName: 'TVA',
    expansionId: 11,
    starts: { us: new Date('2026-09-01T15:00:00Z'), eu: new Date('2026-09-02T04:00:00Z') },
    ends: {},
    encounters: [],
  });
});

afterAll(async () => {
  await drop?.();
  await resetRedis(app);
  await app?.close();
  await upstream.stop();
});

beforeEach(async () => {
  await resetRedis(app);
  await db.collection('lfg_listings').deleteMany({});
  upstream.reset();
  raiderIoDown = false;
  upstream.route(rankwardenLfgRoute(db));
  routeBattleNetUsers(upstream, USERS);
  routeCharacters();
  tokens = {};
  for (const user of USERS) tokens[user.id] = await logInAs(app, user);
  anonymous = (await anonymousTokens(app)).access_token;
});

describe('posting', () => {
  it('posts as one of the caller’s characters, with a short card read from Blizzard', async () => {
    const listing = await post(pvpListing());

    expect(listing).toMatchObject({
      type: 'pvp',
      region: 'eu',
      language: 'en',
      message: 'Disc LF rogue,\n\nchill games',
      discordUrl: 'https://discord.gg/abc123',
      roles: ['dps'],
      specs: [{ class: 'rogue', spec: null }],
      details: { bracket: '2v2', minRating: 1800 },
      capacity: 1,
      full: false,
      owner: {
        battletag: 'Poster#1111',
        character: {
          characterName: 'Healz',
          class: 'priest',
          spec: 'discipline',
          role: 'healer',
          race: 'Undead',
          gender: 'male',
          itemLevel: 712,
          guild: { name: 'Example Guild', realmSlug: 'tarren-mill' },
          pvpRating: 2210,
          mplusScore: null,
          raidProgress: null,
        },
      },
      viewer: { isOwner: true, request: null },
      pending: [],
    });
    expect(listing.id).toMatch(/^[\w-]{12}$/);
    expect(listing.expiresAt).toBe(listing.slots[0].end);
    expect(JSON.stringify(listing)).not.toContain('1001');
    expect(
      upstream.requestsTo('/blizzard/eu/profile/wow/character/tarren-mill/healz/pvp-bracket/2v2'),
    ).toHaveLength(1);
  });

  it('answers gender null on a card stored before gender was kept', async () => {
    const listing = await post(pvpListing());
    await db
      .collection('lfg_listings')
      .updateOne({ _id: listing.id }, { $unset: { 'owner.character.gender': '' } });

    const { body } = await call('GET', `/lfg/listings/${listing.id}`, anonymous);
    expect(body.owner.character).toHaveProperty('gender', null);
  });

  it('stores the listing through Rankwarden, known by the opaque account id', async () => {
    const listing = await post(pvpListing());

    const writes = upstream.requestsTo('/rankwarden/lfg/listings');
    expect(writes.map((request) => request.method)).toEqual(['POST']);
    const stored = await db.collection('lfg_listings').findOne({ _id: listing.id });
    expect(stored).toMatchObject({
      version: 1,
      type: 'pvp',
      owner: { accountId: accountIdOf(POSTER), battletag: 'Poster#1111' },
      requesterIds: [],
    });
    // The end is a date, for the TTL index: the last window's end.
    expect(stored!.expiresAt).toEqual(new Date(listing.slots[0].end));
    expect(JSON.stringify(stored)).not.toContain(String(POSTER.id));
  });

  it('forgets an ended listing at once, before the TTL index removes it', async () => {
    const listing = await post(pvpListing());
    await db
      .collection('lfg_listings')
      .updateOne({ _id: listing.id }, { $set: { expiresAt: new Date(Date.now() - 1000) } });

    expect((await call('GET', `/lfg/listings/${listing.id}`, anonymous)).status).toBe(404);
    expect((await call('GET', '/lfg/listings', anonymous)).body.total).toBe(0);
    expect((await call('GET', '/lfg/mine', as(POSTER))).body.listings).toEqual([]);
  });

  it('answers 502 and keeps nothing when Rankwarden fails', async () => {
    // Every route runs, newest first: the fake Rankwarden must not be among them.
    upstream.reset();
    routeBattleNetUsers(upstream, USERS);
    routeCharacters();
    upstream.route((request) =>
      request.path.startsWith('/rankwarden/lfg/') ? { status: 500 } : undefined,
    );

    const { status, body } = await call('POST', '/lfg/listings', as(POSTER), pvpListing());
    expect(status).toBe(502);
    expect(body.message).toMatch(/try again/);
    expect(await db.collection('lfg_listings').countDocuments()).toBe(0);
  });

  it('refuses another account’s character, HTML, a non-Discord link and windows past 30 days', async () => {
    const notMine = await call(
      'POST',
      '/lfg/listings',
      as(POSTER),
      pvpListing({ character: stabby }),
    );
    expect(notMine.status).toBe(422);

    const html = await call(
      'POST',
      '/lfg/listings',
      as(POSTER),
      pvpListing({ message: 'hi <img src=x onerror=alert(1)>' }),
    );
    expect(html.status).toBe(400);
    expect(JSON.stringify(html.body)).toContain('plain text');

    const link = await call(
      'POST',
      '/lfg/listings',
      as(POSTER),
      pvpListing({ discordUrl: 'https://evil.example/discord.gg/x' }),
    );
    expect(link.status).toBe(400);

    const far = await call(
      'POST',
      '/lfg/listings',
      as(POSTER),
      pvpListing({ slots: [{ start: inHours(24 * 31), end: inHours(24 * 31 + 2) }] }),
    );
    expect(far.status).toBe(400);

    const badSpec = await call(
      'POST',
      '/lfg/listings',
      as(POSTER),
      pvpListing({ specs: [{ class: 'deathknight', spec: 'discipline' }] }),
    );
    expect(badSpec.status).toBe(400);
  });

  it('takes roles and specs as separate wishes: a healer, and a fire mage', async () => {
    const arena = await post(
      pvpListing({ bracket: '3v3', roles: ['healer'], specs: [{ class: 'mage', spec: 'fire' }] }),
    );
    const ids = async (query: string) =>
      ((await call('GET', `/lfg/listings${query}`, anonymous)).body.listings as Json[]).map(
        (listing) => listing.id,
      );

    expect(await ids('?class=mage&spec=fire')).toEqual([arena.id]);
    expect(await ids('?class=priest')).toEqual([arena.id]);
    expect(await ids('?class=mage&spec=frost')).toEqual([]);
    expect(await ids('?class=deathknight')).toEqual([]);
  });

  it('takes no anonymous poster', async () => {
    const { status } = await call('POST', '/lfg/listings', anonymous, pvpListing());
    expect(status).toBe(403);
  });

  it('checks Mythic+ dungeons against the live season and raids against the catalogue', async () => {
    const mplus = await post({
      type: 'mplus',
      character: healz,
      dungeons: [{ dungeon: 'murder-row', keyLevel: 12 }],
      minKeyLevel: 10,
      message: 'Weekly key',
      slots: slots(),
    });
    expect(mplus.details).toEqual({
      season: 'season-mn-1',
      dungeons: [{ slug: 'murder-row', name: 'Murder Row', keyLevel: 12 }],
      minKeyLevel: 10,
    });
    expect(mplus.owner.character).toMatchObject({ mplusScore: 2750.5, mplusScoreColor: '#a335ee' });
    expect(mplus.capacity).toBe(4);

    const unknownDungeon = await call('POST', '/lfg/listings', as(POSTER), {
      type: 'mplus',
      character: healz,
      dungeons: [{ dungeon: 'black-rook-hold' }],
      message: 'x',
      slots: slots(),
    });
    expect(unknownDungeon.status).toBe(422);

    const raid = await post({
      type: 'raid',
      character: healz,
      raid: 'the-venomous-abyss',
      difficulty: 'heroic',
      groupSize: 20,
      message: 'Heroic farm',
      slots: slots(),
    });
    expect(raid).toMatchObject({
      details: {
        raid: { slug: 'the-venomous-abyss', name: 'The Venomous Abyss' },
        difficulty: 'heroic',
        groupSize: 20,
      },
      capacity: 19,
      owner: { character: { raidProgress: { raid: 'the-venomous-abyss', summary: '6/8 H' } } },
    });

    const unknownRaid = await call('POST', '/lfg/listings', as(POSTER), {
      type: 'raid',
      character: healz,
      raid: 'nowhere',
      difficulty: 'heroic',
      groupSize: 10,
      message: 'x',
      slots: slots(),
    });
    expect(unknownRaid.status).toBe(422);
  });

  it('posts for a guild only when the character is in it', async () => {
    const guild = {
      type: 'guild',
      character: healz,
      guildName: 'example guild',
      guildRealmSlug: 'tarren-mill',
      days: ['friday', 'Monday'],
      hours: { start: '18:30', end: '22:00' },
      timeZone: 'Europe/Berlin',
      endsAt: inHours(24 * 20),
      message: 'Recruiting for mythic',
    };
    const posted = await post(guild);
    expect(posted).toMatchObject({
      slots: null,
      details: {
        guildName: 'Example Guild',
        days: ['monday', 'friday'],
        timeZone: 'Europe/Berlin',
      },
      owner: { character: { mplusScore: 2750.5, raidProgress: { summary: '6/8 H' } } },
    });

    const other = await call('POST', '/lfg/listings', as(POSTER), {
      ...guild,
      guildName: 'Another Guild',
    });
    expect(other.status).toBe(422);

    const badZone = await call('POST', '/lfg/listings', as(POSTER), {
      ...guild,
      timeZone: 'Mars/Base',
    });
    expect(badZone.status).toBe(400);
  });

  it('still posts when Raider.io fails, with its fields null', async () => {
    raiderIoDown = true;
    const listing = await post({
      type: 'mplus',
      character: healz,
      message: 'Any key',
      slots: slots(),
    });

    expect(listing.details.dungeons).toEqual([]);
    expect(listing.owner.character).toMatchObject({ spec: 'discipline', mplusScore: null });
  });
});

describe('joining', () => {
  it('runs a request from pending to approved, showing BattleTags only to those allowed', async () => {
    const listing = await post(pvpListing());
    const path = `/lfg/listings/${listing.id}`;

    const asked = await call('POST', `${path}/requests`, as(ROGUE_PLAYER), {
      character: stabby,
      note: 'gl hf',
    });
    expect(asked.status).toBe(201);
    expect(asked.body.viewer.request).toMatchObject({ status: 'pending' });

    const ownerView = (await call('GET', path, as(POSTER))).body;
    expect(ownerView.pending).toHaveLength(1);
    expect(ownerView.pending[0]).toMatchObject({
      battletag: 'Stabby#2222',
      note: 'gl hf',
      // No gender on Stabby's profile: the account list's.
      character: {
        characterName: 'Stabby',
        class: 'rogue',
        spec: 'subtlety',
        gender: 'female',
        pvpRating: 2210,
      },
    });

    const strangerView = (await call('GET', path, as(MAGE_PLAYER))).body;
    expect(strangerView).toMatchObject({
      pending: null,
      pendingCount: 1,
      viewer: { isOwner: false, request: null },
    });

    const requestId = ownerView.pending[0].id;
    const notOwner = await call('POST', `${path}/requests/${requestId}/approve`, as(MAGE_PLAYER));
    expect(notOwner.status).toBe(403);

    const approved = await call('POST', `${path}/requests/${requestId}/approve`, as(POSTER));
    expect(approved.status).toBe(200);
    expect(approved.body).toMatchObject({ full: true, pendingCount: 0 });
    expect(approved.body.approved[0].battletag).toBe('Stabby#2222');

    expect((await call('GET', path, as(MAGE_PLAYER))).body.approved[0]).toMatchObject({
      battletag: null,
      note: null,
    });
    expect((await call('GET', path, anonymous)).body.approved[0].battletag).toBeNull();

    const full = await call('POST', `${path}/requests`, as(MAGE_PLAYER), { character: blinky });
    expect(full.status).toBe(409);
  });

  it('refuses the own listing, a second request, another region and another faction', async () => {
    const listing = await post(pvpListing({ faction: 'horde', bracket: '3v3' }));
    const path = `/lfg/listings/${listing.id}/requests`;

    expect((await call('POST', path, as(POSTER), { character: healz })).status).toBe(422);
    expect((await call('POST', path, as(MAGE_PLAYER), { character: blinky })).status).toBe(422);
    expect(
      (
        await call('POST', path, as(MAGE_PLAYER), {
          character: { region: 'us', realmSlug: 'illidan', characterName: 'Faraway' },
        })
      ).status,
    ).toBe(422);

    expect((await call('POST', path, as(ROGUE_PLAYER), { character: stabby })).status).toBe(201);
    expect((await call('POST', path, as(ROGUE_PLAYER), { character: stabby })).status).toBe(409);
  });

  it('rejects for good, and lets a player withdraw', async () => {
    const listing = await post(pvpListing({ bracket: '3v3' }));
    const path = `/lfg/listings/${listing.id}`;
    await call('POST', `${path}/requests`, as(ROGUE_PLAYER), { character: stabby });
    await call('POST', `${path}/requests`, as(MAGE_PLAYER), { character: blinky });

    const pending = (await call('GET', path, as(POSTER))).body.pending as Json[];
    const rogue = pending.find((request) => request.character.characterName === 'Stabby')!;
    const rejected = await call('POST', `${path}/requests/${rogue.id}/reject`, as(POSTER));
    expect(rejected.body.pendingCount).toBe(1);

    expect((await call('GET', path, as(ROGUE_PLAYER))).body.viewer.request.status).toBe('rejected');
    expect(
      (await call('POST', `${path}/requests`, as(ROGUE_PLAYER), { character: stabby })).status,
    ).toBe(409);

    expect((await call('DELETE', `${path}/requests/mine`, as(MAGE_PLAYER))).status).toBe(204);
    expect((await call('GET', path, as(POSTER))).body.pendingCount).toBe(0);
    expect((await call('DELETE', `${path}/requests/mine`, as(MAGE_PLAYER))).status).toBe(404);
  });

  it('redoes a change that met another one, losing neither', async () => {
    const listing = await post(pvpListing({ bracket: '3v3' }));
    const path = `/lfg/listings/${listing.id}`;
    // Another replica changes the listing between this one's read and write.
    let raced = false;
    upstream.route(async (request) => {
      if (request.method === 'PUT' && !raced) {
        raced = true;
        await db
          .collection('lfg_listings')
          .updateOne({ _id: listing.id }, { $inc: { version: 1 }, $set: { message: 'Raced' } });
      }
      return undefined;
    });

    const asked = await call('POST', `${path}/requests`, as(ROGUE_PLAYER), { character: stabby });
    expect(asked.status, JSON.stringify(asked.body)).toBe(201);
    expect(asked.body).toMatchObject({ message: 'Raced', pendingCount: 1 });

    const puts = upstream.requestsTo(`/rankwarden${path}`).filter((r) => r.method === 'PUT');
    expect(puts.map((request) => (request.body as Json).version)).toEqual([1, 2]);
    expect(await db.collection('lfg_listings').findOne({ _id: listing.id })).toMatchObject({
      version: 3,
      requesterIds: [accountIdOf(ROGUE_PLAYER)],
    });
  });

  it('lists the caller’s listings and requests', async () => {
    const listing = await post(pvpListing({ bracket: '3v3' }));
    await call('POST', `/lfg/listings/${listing.id}/requests`, as(ROGUE_PLAYER), {
      character: stabby,
    });

    const poster = (await call('GET', '/lfg/mine', as(POSTER))).body;
    expect(poster.listings.map((entry: Json) => entry.id)).toEqual([listing.id]);
    expect(poster.requests).toEqual([]);

    const rogue = (await call('GET', '/lfg/mine', as(ROGUE_PLAYER))).body;
    expect(rogue.listings).toEqual([]);
    expect(rogue.requests[0]).toMatchObject({
      id: listing.id,
      viewer: { request: { status: 'pending' } },
    });
  });
});

describe('editing', () => {
  it('changes what may change, keeps the requests, and moves the end everywhere', async () => {
    const listing = await post(pvpListing({ bracket: '3v3' }));
    const path = `/lfg/listings/${listing.id}`;
    await call('POST', `${path}/requests`, as(ROGUE_PLAYER), { character: stabby });

    const later = [{ start: inHours(20), end: inHours(26) }];
    const edited = await call(
      'PUT',
      path,
      as(POSTER),
      pvpListing({
        bracket: '3v3',
        minRating: 2100,
        roles: ['healer'],
        specs: [],
        message: 'Now LF a healer',
        discordUrl: null,
        faction: 'horde',
        slots: later,
      }),
    );

    expect(edited.status, JSON.stringify(edited.body)).toBe(200);
    expect(edited.body).toMatchObject({
      id: listing.id,
      createdAt: listing.createdAt,
      details: { bracket: '3v3', minRating: 2100 },
      roles: ['healer'],
      specs: [],
      message: 'Now LF a healer',
      discordUrl: null,
      faction: 'horde',
      slots: later,
      expiresAt: later[0].end,
      pendingCount: 1,
    });
    expect(edited.body.updatedAt > listing.updatedAt).toBe(true);

    // The new end is stored, so the TTL index and the account reads follow it.
    expect(await db.collection('lfg_listings').findOne({ _id: listing.id })).toMatchObject({
      expiresAt: new Date(later[0].end),
      requesterIds: [accountIdOf(ROGUE_PLAYER)],
    });
    expect((await call('GET', '/lfg/mine', as(ROGUE_PLAYER))).body.requests).toHaveLength(1);
    // A player who never asked is not given the listing.
    expect((await call('GET', '/lfg/mine', as(MAGE_PLAYER))).body.requests).toEqual([]);
  });

  it('refuses another account, and a change of type, poster, bracket, raid or guild', async () => {
    const listing = await post(pvpListing());
    const path = `/lfg/listings/${listing.id}`;

    expect((await call('PUT', path, as(ROGUE_PLAYER), pvpListing())).status).toBe(403);
    expect((await call('PUT', path, anonymous, pvpListing())).status).toBe(403);
    expect((await call('PUT', path, as(POSTER), pvpListing({ bracket: '3v3' }))).status).toBe(422);
    expect(
      (
        await call(
          'PUT',
          path,
          as(POSTER),
          pvpListing({ character: { ...healz, characterName: 'Other' } }),
        )
      ).status,
    ).toBe(422);
    expect(
      (
        await call('PUT', path, as(POSTER), {
          type: 'mplus',
          character: healz,
          message: 'x',
          slots: slots(),
        })
      ).status,
    ).toBe(422);
    expect((await call('PUT', path, as(POSTER), pvpListing({ message: '<b>x</b>' }))).status).toBe(
      400,
    );
    expect((await call('PUT', '/lfg/listings/q3Zk1fP0aB9x', as(POSTER), pvpListing())).status).toBe(
      404,
    );

    const guild = {
      type: 'guild',
      character: healz,
      guildName: 'Example Guild',
      guildRealmSlug: 'tarren-mill',
      days: ['friday'],
      hours: { start: '18:30', end: '22:00' },
      timeZone: 'Europe/Berlin',
      endsAt: inHours(24 * 20),
      message: 'Recruiting',
    };
    const recruiting = await post(guild);
    const guildPath = `/lfg/listings/${recruiting.id}`;
    expect(
      (await call('PUT', guildPath, as(POSTER), { ...guild, guildName: 'Another Guild' })).status,
    ).toBe(422);
    const sooner = inHours(24 * 5);
    const moved = await call('PUT', guildPath, as(POSTER), {
      ...guild,
      days: ['tuesday', 'sunday'],
      endsAt: sooner,
    });
    expect(moved.status).toBe(200);
    expect(moved.body).toMatchObject({
      details: { guildName: 'Example Guild', days: ['tuesday', 'sunday'] },
      expiresAt: sooner,
    });
  });

  it('keeps a raid big enough for the players approved, and its raid', async () => {
    const raid = {
      type: 'raid',
      character: healz,
      raid: 'the-venomous-abyss',
      difficulty: 'heroic',
      groupSize: 3,
      message: 'Heroic clear',
      slots: slots(),
    };
    const listing = await post(raid);
    const path = `/lfg/listings/${listing.id}`;
    for (const [user, character] of [
      [ROGUE_PLAYER, stabby],
      [MAGE_PLAYER, blinky],
    ] as const) {
      await call('POST', `${path}/requests`, as(user), { character });
    }
    for (const request of (await call('GET', path, as(POSTER))).body.pending as Json[]) {
      await call('POST', `${path}/requests/${request.id}/approve`, as(POSTER));
    }

    expect((await call('PUT', path, as(POSTER), { ...raid, groupSize: 2 })).status).toBe(409);
    expect((await call('PUT', path, as(POSTER), { ...raid, raid: 'other-raid' })).status).toBe(422);
    const bigger = await call('PUT', path, as(POSTER), {
      ...raid,
      difficulty: 'mythic',
      groupSize: 20,
    });
    expect(bigger.status).toBe(200);
    expect(bigger.body).toMatchObject({
      details: { difficulty: 'mythic', groupSize: 20 },
      capacity: 19,
      full: false,
    });
    expect(bigger.body.approved).toHaveLength(2);
  });
});

describe('browsing', () => {
  it('pages through listings, newest first, filtered by role, class, spec, bracket, dungeon and raid', async () => {
    // Rogues only.
    const pvp = await post(pvpListing({ roles: [] }));
    const mplus = await post({
      type: 'mplus',
      character: healz,
      // A healer, of any class.
      roles: ['healer'],
      dungeons: [{ dungeon: 'murder-row' }],
      message: 'Key',
      slots: slots(),
    });
    const raid = await post({
      type: 'raid',
      character: healz,
      raid: 'the-venomous-abyss',
      difficulty: 'mythic',
      groupSize: 20,
      message: 'Prog',
      slots: slots(),
    });

    const ids = async (query: string) => {
      const { status, body } = await call('GET', `/lfg/listings${query}`, anonymous);
      expect(status, JSON.stringify(body)).toBe(200);
      return (body.listings as Json[]).map((listing) => listing.id);
    };

    expect(await ids('')).toEqual([raid.id, mplus.id, pvp.id]);
    expect(await ids('?type=mplus')).toEqual([mplus.id]);
    expect(await ids('?role=tank')).toEqual([raid.id]);
    expect(await ids('?role=healer')).toEqual([raid.id, mplus.id]);
    expect(await ids('?role=dps')).toEqual([raid.id, pvp.id]);
    // Classes go through their specs' roles: no death knight or rogue heals.
    expect(await ids('?class=deathknight')).toEqual([raid.id]);
    expect(await ids('?class=rogue')).toEqual([raid.id, pvp.id]);
    expect(await ids('?class=priest')).toEqual([raid.id, mplus.id]);
    expect(await ids('?class=priest&spec=shadow')).toEqual([raid.id]);
    expect(await ids('?class=priest&spec=discipline')).toEqual([raid.id, mplus.id]);
    expect(await ids('?class=rogue&role=healer')).toEqual([]);
    expect(await ids('?bracket=2v2')).toEqual([pvp.id]);
    expect(await ids('?bracket=3v3')).toEqual([]);
    expect(await ids('?dungeon=murder-row')).toEqual([mplus.id]);
    expect(await ids('?raid=the-venomous-abyss&difficulty=mythic')).toEqual([raid.id]);
    expect(await ids('?region=us')).toEqual([]);

    const page = (await call('GET', '/lfg/listings?pageSize=2&page=2', anonymous)).body;
    expect(page).toMatchObject({ page: 2, pageSize: 2, total: 3, totalPages: 2 });
    expect(page.listings.map((listing: Json) => listing.id)).toEqual([pvp.id]);
    expect(page.listings[0].owner.battletag).toBe('Poster#1111');

    expect((await call('GET', '/lfg/listings?type=pvp&dungeon=murder-row', anonymous)).status).toBe(
      400,
    );
    expect((await call('GET', '/lfg/listings?spec=frost', anonymous)).status).toBe(400);
  });

  it('removes a listing for its poster only', async () => {
    const listing = await post(pvpListing());
    const path = `/lfg/listings/${listing.id}`;

    expect((await call('DELETE', path, as(ROGUE_PLAYER))).status).toBe(403);
    expect((await call('DELETE', path, as(POSTER))).status).toBe(204);
    expect((await call('GET', path, anonymous)).status).toBe(404);
    expect((await call('GET', '/lfg/listings', anonymous)).body.total).toBe(0);
  });

  it('lets a moderator remove any listing with the admin key', async () => {
    const listing = await post(pvpListing({ bracket: '3v3' }));
    await call('POST', `/lfg/listings/${listing.id}/requests`, as(ROGUE_PLAYER), {
      character: stabby,
    });
    const moderate = (key?: string) =>
      fetch(`${app.url}/admin/lfg/listings/${listing.id}`, {
        method: 'DELETE',
        headers: key ? { 'x-admin-key': key } : {},
      });

    // A visitor's token is no admin key.
    const withToken = await fetch(`${app.url}/admin/lfg/listings/${listing.id}`, {
      method: 'DELETE',
      headers: { authorization: `Bearer ${as(POSTER)}` },
    });
    expect(withToken.status).toBe(401);
    expect((await moderate('wrong-key')).status).toBe(401);

    const removed = await moderate(ADMIN_KEY);
    expect(removed.status).toBe(200);
    expect(await removed.json()).toMatchObject({
      id: listing.id,
      type: 'pvp',
      owner: { battletag: 'Poster#1111', character: { characterName: 'Healz' } },
      message: listing.message,
    });

    expect((await call('GET', `/lfg/listings/${listing.id}`, anonymous)).status).toBe(404);
    expect((await call('GET', '/lfg/listings', anonymous)).body.total).toBe(0);
    expect((await call('GET', '/lfg/mine', as(POSTER))).body.listings).toEqual([]);
    expect((await call('GET', '/lfg/mine', as(ROGUE_PLAYER))).body.requests).toEqual([]);
    expect((await moderate(ADMIN_KEY)).status).toBe(404);
  });

  it('lets the front end’s origin send PUT and DELETE', async () => {
    const preflight = await fetch(`${app.url}/lfg/listings/q3Zk1fP0aB9x`, {
      method: 'OPTIONS',
      headers: {
        origin: TEST_ORIGIN,
        'access-control-request-method': 'DELETE',
        'access-control-request-headers': 'authorization',
      },
    });

    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('access-control-allow-origin')).toBe(TEST_ORIGIN);
    expect(preflight.headers.get('access-control-allow-methods')).toContain('DELETE');
    expect(preflight.headers.get('access-control-allow-methods')).toContain('PUT');
  });
});
