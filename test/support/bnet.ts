import { createHash, randomBytes } from 'node:crypto';
import { expect } from 'vitest';

import { TEST_CLIENT_ID, TEST_ORIGIN, tokenRequest, type Json, type TestApp } from './app.js';
import type { FakeUpstream, RecordedRequest } from './fake-upstream.js';

/**
 * Battle.net logins for suites that need logged-in players, several at once:
 * each user logs in with the code `code-<id>`, which the fake Battle.net
 * trades for the token `user-<id>`, the key to that user's userinfo and
 * character list.
 */

export const BNET_REDIRECT_URI = `${TEST_ORIGIN}/auth/callback`;
const CLIENT_SECRET = 'test-client-secret';

export interface BattleNetUser {
  id: number;
  battletag: string;
  /** Per region, the account profile's `wow_accounts[].characters`; a region left out has none. */
  characters: Partial<Record<'us' | 'eu' | 'kr' | 'tw', Json[]>>;
}

/** What `bootTestApp` needs for the login. */
export function battleNetEnv(fakeUrl: string): Record<string, string> {
  return {
    BNET_OAUTH_BASE_URL: `${fakeUrl}/bnet`,
    BNET_REDIRECT_URI: 'http://localhost:3001/auth/bnet/callback',
    OIDC_REDIRECT_URIS: BNET_REDIRECT_URI,
    BLIZZARD_CLIENT_ID: TEST_CLIENT_ID,
    BLIZZARD_CLIENT_SECRET: CLIENT_SECRET,
    ACCOUNT_LINK_SECRET: 'test-account-link-secret-of-32-characters',
  };
}

/** A character as Blizzard's account profile lists it. */
export function accountCharacter(
  id: number,
  name: string,
  options: {
    realm?: string;
    realmName?: string;
    classId?: number;
    level?: number;
    faction?: string;
  } = {},
): Json {
  const realm = options.realm ?? 'tarren-mill';
  return {
    character: { href: `https://example/${id}` },
    protected_character: { href: `https://example/protected/${id}` },
    id,
    name,
    realm: { key: { href: '' }, name: options.realmName ?? 'Tarren Mill', id: 1084, slug: realm },
    playable_class: { key: { href: '' }, name: 'Class', id: options.classId ?? 5 },
    playable_race: { key: { href: '' }, name: 'Undead', id: 5 },
    gender: { type: 'FEMALE', name: 'Female' },
    faction: { type: options.faction ?? 'HORDE', name: 'Horde' },
    level: options.level ?? 90,
  };
}

/** Routes the fake Battle.net, the account profiles and Rankwarden's account link. */
export function routeBattleNetUsers(upstream: FakeUpstream, users: readonly BattleNetUser[]): void {
  const byToken = new Map(users.map((user) => [`Bearer user-${user.id}`, user]));
  upstream.route((request: RecordedRequest) => {
    if (request.path === '/bnet/token' && request.method === 'POST') {
      const code = new URLSearchParams(String(request.body)).get('code') ?? '';
      const user = users.find((entry) => code === `code-${entry.id}`);
      if (!user) return { status: 400, body: { error: 'invalid_grant' } };
      return {
        status: 200,
        body: { access_token: `user-${user.id}`, token_type: 'bearer', expires_in: 86_400 },
      };
    }
    const user = byToken.get(String(request.headers.authorization));
    if (request.path === '/bnet/userinfo') {
      return user
        ? { status: 200, body: { sub: String(user.id), id: user.id, battletag: user.battletag } }
        : { status: 401 };
    }
    const profile = /^\/blizzard\/(\w+)\/profile\/user\/wow$/.exec(request.path);
    if (profile) {
      if (!user) return { status: 401 };
      const characters = user.characters[profile[1] as keyof BattleNetUser['characters']];
      return characters
        ? { status: 200, body: { wow_accounts: [{ id: 1, characters }] } }
        : { status: 404 };
    }
    if (request.path === '/rankwarden/accounts/characters') {
      return { status: 200, body: { accountId: 'linked' } };
    }
    return undefined;
  });
}

/** The whole login, as the front end runs it; resolves to the access token. */
export async function logInAs(app: TestApp, user: BattleNetUser): Promise<string> {
  const cookies = new Map<string, string>();
  const navigate = async (url: string) => {
    const response = await fetch(url.startsWith('http') ? url : `${app.url}${url}`, {
      redirect: 'manual',
      headers: { cookie: [...cookies].map(([name, value]) => `${name}=${value}`).join('; ') },
    });
    for (const line of response.headers.getSetCookie()) {
      const [pair] = line.split(';');
      const [name, ...value] = pair.split('=');
      if (value.join('=') === '') cookies.delete(name.trim());
      else cookies.set(name.trim(), value.join('='));
    }
    return response.headers.get('location') ?? '';
  };

  const verifier = randomBytes(32).toString('base64url');
  const auth = new URL(`${app.url}/oidc/auth`);
  auth.search = new URLSearchParams({
    client_id: TEST_CLIENT_ID,
    response_type: 'code',
    redirect_uri: BNET_REDIRECT_URI,
    scope: 'openid api:read account',
    state: randomBytes(16).toString('base64url'),
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
  }).toString();

  const interaction = await navigate(auth.toString());
  const toBattleNet = new URL(await navigate(interaction));
  const bnetState = toBattleNet.searchParams.get('state')!;
  const resume = await navigate(
    `/auth/bnet/callback?${new URLSearchParams({ state: bnetState, code: `code-${user.id}` })}`,
  );
  const back = new URL(await navigate(resume));

  const response = await tokenRequest(app, {
    grant_type: 'authorization_code',
    code: back.searchParams.get('code')!,
    redirect_uri: BNET_REDIRECT_URI,
    code_verifier: verifier,
  });
  expect(response.status).toBe(200);
  return ((await response.json()) as { access_token: string }).access_token;
}
