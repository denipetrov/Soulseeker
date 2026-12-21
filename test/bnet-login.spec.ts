import { createHash, createHmac, randomBytes } from 'node:crypto';
import type { Db } from 'mongodb';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  anonymousTokens,
  bootTestApp,
  resetRedis,
  TEST_CLIENT_ID,
  TEST_ORIGIN,
  tokenRequest,
  type Json,
  type TestApp,
} from './support/app.js';
import { openTestDatabase } from './support/database.js';
import { FakeUpstream, type RecordedRequest } from './support/fake-upstream.js';

const REDIRECT_URI = `${TEST_ORIGIN}/auth/callback`;
const BNET_ID = 123456;
const CLIENT_SECRET = 'test-client-secret';
const LINK_SECRET = 'test-account-link-secret-of-32-characters';

/** The opaque account id, computed as the contract specifies it, not with the app's helper. */
const linkIdOf = (battleNetId: number) =>
  createHmac('sha256', LINK_SECRET).update(`bnet:${battleNetId}`).digest('base64url').slice(0, 22);

let app: TestApp;
let upstream: FakeUpstream;
let db: Db;
let drop: () => Promise<void>;

const LIVE_MPLUS = 'season-mn-2';

const standing = (rating: number, rank: number, previousRating: number | null = null) => ({
  rank,
  rating,
  previousRating,
  played: 20,
  won: 12,
  lost: 8,
  fetchedAt: new Date('2026-12-14T10:00:00Z'),
});

const pvpCharacter = (
  seasonId: number,
  region: string,
  characterId: number,
  name: string,
  brackets: Record<string, ReturnType<typeof standing>>,
) => ({
  seasonId,
  region,
  characterId,
  characterName: name,
  realmSlug: 'tarren-mill',
  brackets,
  ratings: Object.fromEntries(Object.entries(brackets).map(([b, s]) => [b, s.rating])),
});

const mplusCharacter = (season: string, region: string, name: string, score: number) => ({
  season,
  region,
  key: `${region}/tarren-mill/${name.toLowerCase()}`,
  realmSlug: 'tarren-mill',
  nameKey: name.toLowerCase(),
  characterName: name,
  mythicScore: score,
  previousMythicScore: score - 10,
  dungeonsCovered: 1,
  isFullyCovered: false,
  dungeonRuns: [
    {
      dungeon: { id: 1, name: 'Murder Row', slug: 'murder-row', shortName: 'MR' },
      keystoneRunId: 77,
      mythicLevel: 12,
      score: 300.5,
      clearTimeMs: 1_800_000,
      timeRemainingMs: 120_000,
      numChests: 1,
      completedAt: new Date('2026-12-12T20:00:00Z'),
      specId: 252,
      role: 'dps',
    },
  ],
});

/** A browser's cookies for the app's host, as `fetch` will not keep them. */
class CookieJar {
  private readonly cookies = new Map<string, string>();

  take(response: Response): void {
    for (const line of response.headers.getSetCookie()) {
      const [pair] = line.split(';');
      const [name, ...value] = pair.split('=');
      if (value.join('=') === '') this.cookies.delete(name.trim());
      else this.cookies.set(name.trim(), value.join('='));
    }
  }

  header(): string {
    return [...this.cookies].map(([name, value]) => `${name}=${value}`).join('; ');
  }
}

/** One navigation, without following redirects; relative locations resolved against the app. */
async function navigate(
  jar: CookieJar,
  url: string,
): Promise<{ status: number; location: string }> {
  const absolute = url.startsWith('http') ? url : `${app.url}${url}`;
  const response = await fetch(absolute, { redirect: 'manual', headers: { cookie: jar.header() } });
  jar.take(response);

  return { status: response.status, location: response.headers.get('location') ?? '' };
}

interface LoginStart {
  jar: CookieJar;
  verifier: string;
  state: string;
  /** The `state` this service sent to Battle.net. */
  bnetState: string;
  authorizeUrl: URL;
}

/** Farseer's authorization request, then this service's redirect to Battle.net. */
async function startLogin(jar = new CookieJar()): Promise<LoginStart> {
  const verifier = randomBytes(32).toString('base64url');
  const state = randomBytes(32).toString('base64url');
  const auth = new URL(`${app.url}/oidc/auth`);
  auth.search = new URLSearchParams({
    client_id: TEST_CLIENT_ID,
    response_type: 'code',
    redirect_uri: REDIRECT_URI,
    scope: 'openid api:read account',
    state,
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
  }).toString();

  const toInteraction = await navigate(jar, auth.toString());
  expect(toInteraction.location).toMatch(/\/auth\/bnet\/login\/[\w-]+$/);

  const toBattleNet = await navigate(jar, toInteraction.location);
  expect(toBattleNet.status).toBe(302);
  const authorizeUrl = new URL(toBattleNet.location);

  return {
    jar,
    verifier,
    state,
    bnetState: authorizeUrl.searchParams.get('state')!,
    authorizeUrl,
  };
}

/** Battle.net's redirect back, then the resume: the front end's callback URL. */
async function finishLogin(login: LoginStart, query: Record<string, string>): Promise<URL> {
  const callback = await navigate(
    login.jar,
    `/auth/bnet/callback?${new URLSearchParams({ state: login.bnetState, ...query })}`,
  );
  expect(callback.location).toMatch(/\/oidc\/auth\//);

  const resumed = await navigate(login.jar, callback.location);
  expect(resumed.location.startsWith(REDIRECT_URI)).toBe(true);

  return new URL(resumed.location);
}

interface Tokens {
  access_token: string;
  refresh_token: string;
  scope: string;
}

async function logIn(jar = new CookieJar()): Promise<Tokens> {
  const login = await startLogin(jar);
  const back = await finishLogin(login, { code: 'bnet-code' });
  expect(back.searchParams.get('state')).toBe(login.state);

  const response = await tokenRequest(app, {
    grant_type: 'authorization_code',
    code: back.searchParams.get('code')!,
    redirect_uri: REDIRECT_URI,
    code_verifier: login.verifier,
  });
  expect(response.status).toBe(200);

  return response.json() as Promise<Tokens>;
}

async function get(
  path: string,
  token: string,
): Promise<{ status: number; body: Json; headers: Headers }> {
  const response = await fetch(`${app.url}${path}`, {
    headers: { authorization: `Bearer ${token}` },
  });

  return {
    status: response.status,
    body: (await response.json()) as Json,
    headers: response.headers,
  };
}

const character = (id: number, name: string, level: number, extra: Json = {}) => ({
  character: { href: `https://example/${id}` },
  protected_character: { href: `https://example/protected/${id}` },
  id,
  name,
  realm: { key: { href: '' }, name: 'Tarren Mill', id: 1084, slug: 'tarren-mill' },
  playable_class: { key: { href: '' }, name: 'Death Knight', id: 6 },
  playable_race: { key: { href: '' }, name: 'Orc', id: 2 },
  gender: { type: 'FEMALE', name: 'Female' },
  faction: { type: 'HORDE', name: 'Horde' },
  level,
  ...extra,
});

/**
 * Per character (lowercase): the guild its Blizzard profile names, null for
 * none, or a status Blizzard answers instead.
 */
const GUILDS: Record<string, Json | number | null> = {
  // A guild on another realm than the character's.
  alpha: { id: 9, name: 'Example Guild', realm: { slug: 'draenor' } },
  // Older answers name no realm: the character's own.
  charlie: { id: 10, name: 'Home Guild' },
  bravo: null,
  // No profile (not logged in for a long while). A 5xx would hold the read up with retries.
  yankee: 404,
};

/** Per region: the user's characters, or a status Blizzard answers instead. */
let regions: Record<string, Json | number>;
let tokenExpiresIn: number;
/** Battle.net's userinfo names a second account. */
let otherAccount: boolean;

function routeBattleNet(): void {
  upstream.route((request: RecordedRequest) => {
    if (request.path === '/bnet/token' && request.method === 'POST') {
      const basic = Buffer.from(`${TEST_CLIENT_ID}:${CLIENT_SECRET}`).toString('base64');
      const form = new URLSearchParams(String(request.body));
      if (request.headers.authorization !== `Basic ${basic}` || form.get('code') !== 'bnet-code') {
        return { status: 400, body: { error: 'invalid_grant' } };
      }
      return {
        status: 200,
        body: { access_token: 'user-token', token_type: 'bearer', expires_in: tokenExpiresIn },
      };
    }
    if (request.path === '/bnet/userinfo') {
      return request.headers.authorization === 'Bearer user-token'
        ? {
            status: 200,
            body: otherAccount
              ? { sub: String(BNET_ID + 1), id: BNET_ID + 1, battletag: 'Other#5678' }
              : { sub: String(BNET_ID), id: BNET_ID, battletag: 'Name#1234' },
          }
        : { status: 401 };
    }
    const profile = /^\/blizzard\/(\w+)\/profile\/user\/wow$/.exec(request.path);
    if (profile) {
      if (request.headers.authorization !== 'Bearer user-token') return { status: 401 };
      const answer = regions[profile[1]];
      if (typeof answer === 'number') return { status: answer };
      return { status: 200, body: answer };
    }
    if (request.path === '/rankwarden/accounts/characters') {
      return { status: 200, body: { accountId: linkIdOf(BNET_ID) } };
    }
    // Each character's own profile, read for its guild with the app's token.
    const character = /^\/blizzard\/\w+\/profile\/wow\/character\/[\w-]+\/(\w+)$/.exec(
      request.path,
    );
    if (character) {
      const guild = GUILDS[character[1]];
      if (typeof guild === 'number') return { status: guild };
      return {
        status: 200,
        body: {
          id: 1,
          name: character[1],
          level: 90,
          race: { id: 2, name: 'Orc' },
          character_class: { id: 6, name: 'Death Knight' },
          realm: { id: 1084, name: 'Tarren Mill', slug: 'tarren-mill' },
          ...(guild ? { guild } : {}),
        },
      };
    }
    return undefined;
  });
}

const rankwardenPushes = () =>
  upstream.requestsTo('/rankwarden/accounts/characters').map((request) => request.body as Json);

/** Lets the background work after a login or a read (the Rankwarden push) land. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 150));

beforeAll(async () => {
  upstream = new FakeUpstream();
  const fakeUrl = await upstream.start();
  app = await bootTestApp({
    upstream,
    env: {
      BNET_OAUTH_BASE_URL: `${fakeUrl}/bnet`,
      BNET_REDIRECT_URI: 'http://localhost:3001/auth/bnet/callback',
      OIDC_REDIRECT_URIS: REDIRECT_URI,
      BLIZZARD_CLIENT_ID: TEST_CLIENT_ID,
      BLIZZARD_CLIENT_SECRET: CLIENT_SECRET,
      ACCOUNT_LINK_SECRET: LINK_SECRET,
      RATE_LIMIT_API_PER_MINUTE: '1000',
    },
  });

  // What Rankwarden holds: Alpha on PvP ladders, Charlie on the Mythic+ board,
  // Bravo on both, Yankee only in past seasons.
  ({ db, drop } = await openTestDatabase(app.dbName));
  await db.collection('season_state').insertMany([
    { region: 'eu', seasonId: 42 },
    { region: 'us', seasonId: 42 },
  ]);
  await db.collection('mplus_season_state').insertMany([
    { region: 'eu', season: LIVE_MPLUS },
    { region: 'us', season: LIVE_MPLUS },
  ]);
  await db.collection('characters').insertMany([
    pvpCharacter(42, 'eu', 202, 'Alpha', {
      '3v3': standing(2105, 4120, 2090),
      'shuffle-deathknight-unholy': standing(2410, 812),
    }),
    pvpCharacter(42, 'eu', 201, 'Bravo', { '2v2': standing(1800, 9000, 1800) }),
    pvpCharacter(41, 'us', 301, 'Yankee', { '3v3': standing(2600, 100) }),
    // Same id, another region: not Charlie.
    pvpCharacter(42, 'us', 203, 'Charlie', { '3v3': standing(2700, 50) }),
  ]);
  await db
    .collection('mplus_characters')
    .insertMany([
      mplusCharacter(LIVE_MPLUS, 'eu', 'Charlie', 3100.5),
      mplusCharacter(LIVE_MPLUS, 'eu', 'Bravo', 2500),
      mplusCharacter('season-mn-1', 'us', 'Yankee', 3300),
    ]);
});

afterAll(async () => {
  await drop?.();
  await resetRedis(app);
  await app?.close();
  await upstream.stop();
});

beforeEach(async () => {
  await resetRedis(app);
  upstream.reset();
  tokenExpiresIn = 86_400;
  otherAccount = false;
  regions = {
    eu: {
      wow_accounts: [
        { id: 1, characters: [character(201, 'Bravo', 80), character(202, 'Alpha', 90)] },
        { id: 2, characters: [character(203, 'Charlie', 90, { faction: { type: 'ALLIANCE' } })] },
      ],
    },
    us: { wow_accounts: [{ id: 3, characters: [character(301, 'Yankee', 70)] }] },
    // No WoW account in these regions.
    kr: 403,
    tw: 404,
  };
  routeBattleNet();
});

describe('Battle.net login', () => {
  it('sends the browser to Battle.net with this service’s client and its own state', async () => {
    const login = await startLogin();

    expect(login.authorizeUrl.origin + login.authorizeUrl.pathname).toBe(
      `${upstream.url}/bnet/authorize`,
    );
    expect(Object.fromEntries(login.authorizeUrl.searchParams)).toEqual({
      client_id: TEST_CLIENT_ID,
      response_type: 'code',
      scope: 'openid wow.profile',
      redirect_uri: 'http://localhost:3001/auth/bnet/callback',
      state: expect.stringMatching(/^[\w-]+\.[\w-]{43}$/),
    });
    expect(login.bnetState).not.toContain(login.state);
  });

  it('issues tokens for bnet:<id> with api:read and account, and /session names the BattleTag', async () => {
    const tokens = await logIn();

    expect(tokens.scope).toBe('api:read account');
    expect(tokens.refresh_token).toBeTruthy();

    const { status, body } = await get('/session', tokens.access_token);
    expect(status).toBe(200);
    expect(body).toEqual({
      subject: `bnet:${BNET_ID}`,
      anonymous: false,
      scopes: ['api:read', 'account'],
      battletag: 'Name#1234',
    });
  });

  it('refreshes like an anonymous session, rotating the token', async () => {
    const tokens = await logIn();

    const response = await tokenRequest(app, {
      grant_type: 'refresh_token',
      refresh_token: tokens.refresh_token,
    });
    expect(response.status).toBe(200);
    const refreshed = (await response.json()) as Json;
    expect(refreshed.refresh_token).not.toBe(tokens.refresh_token);

    const { body } = await get('/session', refreshed.access_token);
    expect(body.subject).toBe(`bnet:${BNET_ID}`);
  });

  it('asks Battle.net again on a second login from the same browser', async () => {
    const browser = new CookieJar();
    await logIn(browser);

    // The browser still holds its session with the authorization server.
    const second = await startLogin(browser);

    expect(second.authorizeUrl.pathname).toBe('/bnet/authorize');
  });

  it('logs another account in on a browser that holds the first one’s session', async () => {
    const browser = new CookieJar();
    await logIn(browser);
    otherAccount = true;

    const tokens = await logIn(browser);

    const { body } = await get('/session', tokens.access_token);
    expect(body).toMatchObject({ subject: `bnet:${BNET_ID + 1}`, battletag: 'Other#5678' });
  });

  it('answers the front end’s callback with access_denied when the user cancels', async () => {
    const login = await startLogin();
    const back = await finishLogin(login, {
      error: 'access_denied',
      error_description: 'The user cancelled',
    });

    expect(back.searchParams.get('error')).toBe('access_denied');
    expect(back.searchParams.get('error_description')).toBe('The user cancelled');
    expect(back.searchParams.get('state')).toBe(login.state);
    expect(back.searchParams.get('code')).toBeNull();
  });

  it('answers access_denied for a state whose nonce does not match', async () => {
    const login = await startLogin();
    login.bnetState = `${login.bnetState.split('.')[0]}.${'x'.repeat(43)}`;
    const back = await finishLogin(login, { code: 'bnet-code' });

    expect(back.searchParams.get('error')).toBe('access_denied');
    expect(upstream.requestsTo('/bnet/token')).toHaveLength(0);
  });

  it('answers server_error when Battle.net refuses the code', async () => {
    const login = await startLogin();
    const back = await finishLogin(login, { code: 'not-the-code' });

    expect(back.searchParams.get('error')).toBe('server_error');
  });

  it('answers 400 for a callback that names no known login', async () => {
    const jar = new CookieJar();
    const response = await fetch(`${app.url}/auth/bnet/callback?code=x&state=unknown.nonce`, {
      redirect: 'manual',
      headers: { cookie: jar.header() },
    });

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: 'invalid_request' });
  });

  it('forgets the account on logout', async () => {
    const tokens = await logIn();

    const revoked = await fetch(`${app.url}/oidc/token/revocation`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', origin: TEST_ORIGIN },
      body: new URLSearchParams({
        token: tokens.refresh_token,
        token_type_hint: 'refresh_token',
        client_id: TEST_CLIENT_ID,
      }),
    });
    expect(revoked.status).toBe(200);
    await settle();

    // The access token lives out its 10 minutes, without the BattleTag behind it.
    const { body } = await get('/session', tokens.access_token);
    expect(body.battletag).toBeUndefined();
    const refresh = await tokenRequest(app, {
      grant_type: 'refresh_token',
      refresh_token: tokens.refresh_token,
    });
    expect(refresh.status).toBe(400);
  });
});

describe('GET /me/characters', () => {
  it('lists every region’s characters, highest level first, and links them in Rankwarden', async () => {
    const tokens = await logIn();
    await settle();

    const { status, body } = await get('/me/characters', tokens.access_token);

    expect(status).toBe(200);
    expect(body).toEqual({
      characters: [
        {
          region: 'eu',
          id: 202,
          realm: 'tarren-mill',
          realmName: 'Tarren Mill',
          name: 'Alpha',
          level: 90,
          class: 'deathknight',
          race: 'Orc',
          gender: 'female',
          faction: 'horde',
          guild: { name: 'Example Guild', realmSlug: 'draenor' },
          accessible: true,
          pvp: expect.any(Object),
          mplus: null,
        },
        expect.objectContaining({ name: 'Charlie', level: 90, faction: 'alliance' }),
        expect.objectContaining({ name: 'Bravo', level: 80 }),
        expect.objectContaining({ region: 'us', name: 'Yankee', level: 70 }),
      ],
      fetchedAt: expect.any(String),
      stale: false,
    });

    // Read once, at login, for every region; the request above was served from it.
    expect(upstream.requestsTo('/blizzard/eu/profile/user/wow')).toHaveLength(1);
    expect(upstream.requestsTo('/blizzard/eu/profile/user/wow')[0].query.get('namespace')).toBe(
      'profile-eu',
    );
    // The opaque id only: the Battle.net id never leaves this service.
    expect(rankwardenPushes()).toEqual([
      {
        accountId: linkIdOf(BNET_ID),
        characters: [
          { region: 'eu', realmSlug: 'tarren-mill', name: 'Alpha', characterId: 202 },
          { region: 'eu', realmSlug: 'tarren-mill', name: 'Charlie', characterId: 203 },
          { region: 'eu', realmSlug: 'tarren-mill', name: 'Bravo', characterId: 201 },
          { region: 'us', realmSlug: 'tarren-mill', name: 'Yankee', characterId: 301 },
        ],
      },
    ]);
  });

  it('names each character’s guild, and null when it has none or no profile', async () => {
    const tokens = await logIn();
    await settle();

    const { body } = await get('/me/characters', tokens.access_token);
    const guilds = Object.fromEntries(
      (body.characters as Json[]).map((character) => [character.name, character.guild]),
    );

    expect(guilds).toEqual({
      Alpha: { name: 'Example Guild', realmSlug: 'draenor' },
      Charlie: { name: 'Home Guild', realmSlug: 'tarren-mill' },
      Bravo: null,
      Yankee: null,
    });
    // Read with the list, at login, not again for the request above.
    expect(
      upstream.requestsTo('/blizzard/eu/profile/wow/character/tarren-mill/alpha'),
    ).toHaveLength(1);
  });

  it('adds each character’s current PvP and Mythic+ standing, and marks the unknown ones', async () => {
    const tokens = await logIn();
    await settle();

    const { body } = await get('/me/characters', tokens.access_token);
    const byName = Object.fromEntries(
      (body.characters as Json[]).map((character) => [character.name, character]),
    );

    // PvP only: every ladder, highest rating first.
    expect(byName.Alpha).toMatchObject({ accessible: true, mplus: null });
    expect(byName.Alpha.pvp).toEqual({
      seasonId: 42,
      // Not asked of Blizzard by Rankwarden yet.
      profileStatus: null,
      brackets: [
        {
          bracket: 'shuffle-deathknight-unholy',
          rating: 2410,
          previousRating: null,
          rank: 812,
          played: 20,
          won: 12,
          lost: 8,
        },
        {
          bracket: '3v3',
          rating: 2105,
          previousRating: 2090,
          rank: 4120,
          played: 20,
          won: 12,
          lost: 8,
        },
      ],
    });

    // Mythic+ only (the us document with the same id is another character).
    expect(byName.Charlie).toMatchObject({ accessible: true, pvp: null });
    expect(byName.Charlie.mplus).toEqual({
      season: LIVE_MPLUS,
      mythicScore: 3100.5,
      previousMythicScore: 3090.5,
      dungeonsCovered: 1,
      isFullyCovered: false,
      bestRuns: [
        {
          dungeon: { id: 1, name: 'Murder Row', slug: 'murder-row', shortName: 'MR' },
          keystoneRunId: 77,
          mythicLevel: 12,
          score: 300.5,
          clearTimeMs: 1_800_000,
          timeRemainingMs: 120_000,
          numChests: 1,
          completedAt: '2026-12-12T20:00:00.000Z',
          specId: 252,
          role: 'dps',
        },
      ],
    });

    // Both.
    expect(byName.Bravo).toMatchObject({
      accessible: true,
      pvp: { seasonId: 42, brackets: [expect.objectContaining({ bracket: '2v2', rating: 1800 })] },
      mplus: expect.objectContaining({ season: LIVE_MPLUS, mythicScore: 2500 }),
    });

    // Neither in the current seasons: nothing to link to.
    expect(byName.Yankee).toMatchObject({ accessible: false, pvp: null, mplus: null });
  });

  it('treats a hidden player as unknown', async () => {
    await db
      .collection('hidden_entries')
      .insertOne({ kind: 'character', key: 'eu/tarren-mill/bravo' });
    try {
      const tokens = await logIn();
      await settle();

      const { body } = await get('/me/characters', tokens.access_token);
      const bravo = (body.characters as Json[]).find((character) => character.name === 'Bravo');

      expect(bravo).toMatchObject({ accessible: false, pvp: null, mplus: null });
    } finally {
      await db.collection('hidden_entries').deleteMany({});
    }
  });

  it('answers the last list, stale, once the Blizzard token has expired', async () => {
    // Expired before the first read: nothing to fall back on.
    tokenExpiresIn = 1;
    const tokens = await logIn();
    await settle();

    const { status, body } = await get('/me/characters', tokens.access_token);

    expect(status).toBe(200);
    expect(body).toEqual({ characters: [], fetchedAt: null, stale: true });
    expect(upstream.requestsTo('/blizzard/eu/profile/user/wow')).toHaveLength(0);
    expect(rankwardenPushes()).toHaveLength(0);
  });

  it('neither stores nor links a list a region failed for', async () => {
    regions.us = 503;
    const tokens = await logIn();
    await settle();

    const { body } = await get('/me/characters', tokens.access_token);

    expect(body).toMatchObject({ characters: [], fetchedAt: null, stale: true });
    expect(rankwardenPushes()).toHaveLength(0);
  });

  it('answers 403 insufficient_scope to an anonymous token', async () => {
    const { access_token } = await anonymousTokens(app);

    const { status, body, headers } = await get('/me/characters', access_token);

    expect(status).toBe(403);
    expect(body).toMatchObject({ error: 'insufficient_scope' });
    expect(headers.get('www-authenticate')).toMatch(/^Bearer error="insufficient_scope"/);
  });
});
