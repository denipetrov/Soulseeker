import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  anonymousTokens,
  bootTestApp,
  resetRedis,
  TEST_CLIENT_ID,
  TEST_ORIGIN,
  type Json,
  type TestApp,
} from './support/app.js';

/**
 * The front end's server renderer (SSR): a confidential client that obtains
 * its own `api:read` token with `client_credentials`, as Farseer's
 * `rendererToken.ts` asks for it.
 */

const RENDERER_ID = 'farseer-renderer';
const RENDERER_SECRET = 'renderer-secret-of-at-least-32-characters';

let app: TestApp;

beforeAll(async () => {
  app = await bootTestApp({
    env: {
      RENDERER_CLIENT_ID: RENDERER_ID,
      RENDERER_CLIENT_SECRET: RENDERER_SECRET,
      RATE_LIMIT_RENDERER_PER_MINUTE: '5',
      RATE_LIMIT_API_PER_MINUTE: '2',
      RATE_LIMIT_API_IP_PER_MINUTE: '3',
      RATE_LIMIT_TOKEN_PER_MINUTE: '1',
    },
  });
});

afterAll(async () => {
  await app?.close();
});

beforeEach(async () => {
  await resetRedis(app);
});

/** As Farseer sends it: HTTP Basic of the form-encoded id and secret, and no Origin. */
const basic = (id: string, secret: string) =>
  `Basic ${Buffer.from(`${encodeURIComponent(id)}:${encodeURIComponent(secret)}`).toString('base64')}`;

function rendererToken(
  form: Record<string, string> = { grant_type: 'client_credentials', scope: 'api:read' },
  headers: Record<string, string> = { authorization: basic(RENDERER_ID, RENDERER_SECRET) },
): Promise<Response> {
  return fetch(`${app.url}/oidc/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers },
    body: new URLSearchParams(form),
  });
}

async function accessToken(scope = 'api:read'): Promise<Json> {
  const response = await rendererToken({ grant_type: 'client_credentials', scope });
  expect(response.status, await response.clone().text()).toBe(200);
  return (await response.json()) as Json;
}

const call = (path: string, token: string) =>
  fetch(`${app.url}${path}`, { headers: { authorization: `Bearer ${token}` } });

const claims = (jwt: string): Json =>
  JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url').toString('utf8')) as Json;

describe('server renderer client', () => {
  it('issues an api:read token without an Origin, for the client itself', async () => {
    const body = await accessToken();

    expect(body).toMatchObject({ token_type: 'Bearer', expires_in: 600, scope: 'api:read' });
    expect(body.refresh_token).toBeUndefined();
    expect(claims(body.access_token)).toMatchObject({
      sub: `client:${RENDERER_ID}`,
      client_id: RENDERER_ID,
      aud: 'https://api.rankwarden.local',
      iss: 'http://localhost:3001/oidc',
    });

    const session = await call('/session', body.access_token);
    expect(session.status).toBe(200);
    expect(await session.json()).toMatchObject({
      subject: `client:${RENDERER_ID}`,
      anonymous: false,
      scopes: ['api:read'],
    });
  });

  it('never grants account, so no account route answers it', async () => {
    const body = await accessToken('api:read account');

    expect(body.scope).toBe('api:read');
    expect(claims(body.access_token).scope).toBe('api:read');
    expect((await call('/me/characters', body.access_token)).status).toBe(403);
  });

  it('is not held to the per-address limit on new sessions', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 3; i += 1) statuses.push((await rendererToken()).status);

    expect(statuses).toEqual([200, 200, 200]);
  });

  it('refuses a wrong secret, another grant, and an unknown client without an Origin', async () => {
    const wrongSecret = await rendererToken(undefined, {
      authorization: basic(RENDERER_ID, 'not-the-secret-not-the-secret-not-it'),
    });
    expect(wrongSecret.status).toBe(401);
    expect(await wrongSecret.json()).toMatchObject({ error: 'invalid_client' });

    const anonymousGrant = await rendererToken({
      grant_type: 'urn:soulseeker:grant-type:anonymous',
    });
    expect(anonymousGrant.status).toBe(400);
    expect(await anonymousGrant.json()).toMatchObject({
      error: 'invalid_request',
      error_description: 'requested grant type is not allowed for this client',
    });

    // Only the renderer's id passes the Origin gate without an Origin.
    const stranger = await rendererToken(undefined, {
      authorization: basic('someone-else', RENDERER_SECRET),
    });
    expect(stranger.status).toBe(403);
    expect(await stranger.json()).toMatchObject({ error: 'access_denied' });

    const noAuth = await rendererToken(undefined, {});
    expect(noAuth.status).toBe(403);
  });

  it('keeps client_credentials from the browser client', async () => {
    const response = await rendererToken(
      { grant_type: 'client_credentials', client_id: TEST_CLIENT_ID, scope: 'api:read' },
      { origin: TEST_ORIGIN },
    );

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      error: 'invalid_request',
      error_description: 'requested grant type is not allowed for this client',
    });
  });

  it('has its own API ceiling, above a visitor’s, and none per address', async () => {
    const { access_token } = await accessToken();

    const statuses: number[] = [];
    for (let i = 0; i < 6; i += 1) statuses.push((await call('/session', access_token)).status);
    // Five a minute here, past the per-subject (2) and per-address (3) limits.
    expect(statuses).toEqual([200, 200, 200, 200, 200, 429]);

    // Its requests are not counted against the address a visitor shares.
    const visitor = (await anonymousTokens(app)).access_token;
    expect((await call('/session', visitor)).status).toBe(200);
    expect((await call('/session', visitor)).status).toBe(200);
  });
});
