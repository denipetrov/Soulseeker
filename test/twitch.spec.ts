import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  anonymousTokens,
  bootTestApp,
  resetRedis,
  type Json,
  type TestApp,
} from './support/app.js';
import type { RecordedRequest } from './support/fake-upstream.js';

let app: TestApp;
let token: string;
let issued: number;
/** Answers 401 to the next Helix request, as Twitch does for a revoked token. */
let revokeOnce: boolean;
let failHelix: boolean;

const WOW = '18122';

/** A live stream as Helix lists it. */
const stream = (login: string, language: string, viewers: number, game = 'World of Warcraft') => ({
  id: `s-${login}`,
  user_id: `u-${login}`,
  user_login: login,
  user_name: login.toUpperCase(),
  game_id: game === 'World of Warcraft' ? WOW : '1',
  game_name: game,
  type: 'live',
  title: `${login} live`,
  viewer_count: viewers,
  started_at: '2026-12-07T08:00:00Z',
  language,
  thumbnail_url: `https://previews.example/live_user_${login}-{width}x{height}.jpg`,
  tag_ids: [],
  tags: [language === 'de' ? 'Deutsch' : 'English'],
  is_mature: false,
});

/** Three German streams, and twenty-five English ones. */
const LIVE = {
  de: [stream('de_two', 'de', 900), stream('de_one', 'de', 1500), stream('de_three', 'de', 40)],
  en: Array.from({ length: 25 }, (_, index) => stream(`en_${index + 1}`, 'en', 10_000 - index)),
};
/** Live featured streamers: one also on the English list, one in another game. */
const FEATURED_LIVE = [LIVE.en[4], stream('other_game', 'fr', 12, 'Just Chatting')];

const helix = (path: string) => app.upstream.requestsTo(`/twitch/helix/${path}`);
const tokenRequests = () => app.upstream.requestsTo('/twitch/oauth2/token');

async function get(query: string): Promise<{ status: number; body: Json }> {
  const response = await fetch(`${app.url}/twitch/streams${query}`, {
    headers: { authorization: `Bearer ${token}` },
  });

  return { status: response.status, body: (await response.json()) as Json };
}

function helixRoute(request: RecordedRequest) {
  if (request.path === '/twitch/oauth2/token' && request.method === 'POST') {
    issued += 1;
    return { status: 200, body: { access_token: `tok-${issued}`, expires_in: 5_000_000 } };
  }
  if (!request.path.startsWith('/twitch/helix/')) return undefined;

  if (failHelix) return { status: 500, body: {} };
  if (revokeOnce) {
    revokeOnce = false;
    return { status: 401, body: { message: 'Invalid OAuth token' } };
  }

  if (request.path === '/twitch/helix/streams') {
    const logins = request.query.getAll('user_login');
    if (logins.length > 0) {
      return {
        status: 200,
        body: { data: FEATURED_LIVE.filter((live) => logins.includes(live.user_login)) },
      };
    }
    const language = request.query.get('language') as keyof typeof LIVE;
    const first = Number(request.query.get('first'));
    // Helix sorts by viewers; the fake does not, so the service's own sort is tested.
    return { status: 200, body: { data: (LIVE[language] ?? []).slice(0, first) } };
  }

  if (request.path === '/twitch/helix/users') {
    return {
      status: 200,
      body: {
        data: request.query.getAll('id').map((id) => ({
          id,
          login: id.slice(2),
          profile_image_url: `https://pictures.example/${id}.png`,
        })),
      },
    };
  }

  return undefined;
}

beforeAll(async () => {
  app = await bootTestApp({
    env: { RATE_LIMIT_API_PER_MINUTE: '1000', TWITCH_RETRY_LIMIT: '0' },
  });
});

afterAll(async () => {
  await resetRedis(app);
  await app?.close();
});

beforeEach(async () => {
  await resetRedis(app);
  app.upstream.reset();
  issued = 0;
  revokeOnce = false;
  failHelix = false;
  app.upstream.route(helixRoute);
  token = (await anonymousTokens(app)).access_token;
});

describe('GET /twitch/streams', () => {
  it('lists the language’s streams by viewers, then fills with English ones', async () => {
    const { status, body } = await get('?locale=de_DE');

    expect(status).toBe(200);
    expect(body.locale).toBe('de_DE');
    expect(body.language).toBe('de');
    expect(body.streams).toHaveLength(10);
    expect(body.streams.map((s: Json) => [s.rank, s.login, s.source])).toEqual([
      [1, 'de_one', 'language'],
      [2, 'de_two', 'language'],
      [3, 'de_three', 'language'],
      ...Array.from({ length: 7 }, (_, index) => [index + 4, `en_${index + 1}`, 'fallback']),
    ]);
    expect(body.streams[0]).toEqual({
      rank: 1,
      source: 'language',
      userId: 'u-de_one',
      login: 'de_one',
      displayName: 'DE_ONE',
      title: 'de_one live',
      viewerCount: 1500,
      startedAt: '2026-12-07T08:00:00Z',
      language: 'de',
      gameName: 'World of Warcraft',
      thumbnailUrl: 'https://previews.example/live_user_de_one-440x248.jpg',
      profileImageUrl: 'https://pictures.example/u-de_one.png',
      url: 'https://www.twitch.tv/de_one',
      tags: ['Deutsch'],
      isMature: false,
    });
  });

  it('asks Twitch for World of Warcraft in the mapped language, with the app token', async () => {
    await get('?locale=de_DE');

    const [german] = helix('streams');
    expect(german.query.get('game_id')).toBe(WOW);
    expect(german.query.get('language')).toBe('de');
    expect(german.query.get('type')).toBe('live');
    expect(tokenRequests()).toHaveLength(1);
    expect(tokenRequests()[0].body).toBe(
      'client_id=test-twitch-client&client_secret=test-twitch-secret&grant_type=client_credentials',
    );
  });

  it('maps any spelling of a locale, and country variants to one language', async () => {
    const { body } = await get('?locale=pt-br');

    expect(body.locale).toBe('pt_BR');
    expect(body.language).toBe('pt');
  });

  it('defaults to English, which needs no fill', async () => {
    const { body } = await get('');

    expect(body.language).toBe('en');
    expect(body.streams.map((s: Json) => s.source)).toEqual(Array(10).fill('language'));
    expect(helix('streams')).toHaveLength(1);
  });

  it('puts live featured streamers first, once each, and leaves offline ones out', async () => {
    const { body } = await get('?locale=de_DE&featured=EN_5,other_game,offline_one');

    expect(body.streams.map((s: Json) => [s.login, s.source])).toEqual([
      ['en_5', 'featured'],
      ['other_game', 'featured'],
      ['de_one', 'language'],
      ['de_two', 'language'],
      ['de_three', 'language'],
      ['en_1', 'fallback'],
      ['en_2', 'fallback'],
      ['en_3', 'fallback'],
      ['en_4', 'fallback'],
      ['en_6', 'fallback'],
    ]);
    expect(body.streams[1].gameName).toBe('Just Chatting');
    const [featured] = helix('streams').filter((r) => r.query.has('user_login'));
    expect(featured.query.getAll('user_login')).toEqual(['en_5', 'offline_one', 'other_game']);
  });

  it('serves a second visitor from Redis, Twitch untouched', async () => {
    await get('?locale=de_DE');
    const before = app.upstream.requests.length;
    const { status } = await get('?locale=de_DE');

    expect(status).toBe(200);
    expect(app.upstream.requests.length).toBe(before);
  });

  it('takes a new token and retries once when Twitch refuses the stored one', async () => {
    await get('?locale=de_DE');
    revokeOnce = true;

    // Portuguese is not cached yet, so it is the next Helix request.
    const { status } = await get('?locale=pt_BR');

    expect(status).toBe(200);
    expect(tokenRequests()).toHaveLength(2);
  });

  it('is a 502 when Twitch fails', async () => {
    failHelix = true;

    expect((await get('?locale=de_DE')).status).toBe(502);
  });

  it('refuses an unknown locale and a malformed featured list', async () => {
    expect((await get('?locale=xx_YY')).status).toBe(400);
    expect((await get('?featured=bad%20login')).status).toBe(400);
    expect(
      (await get(`?featured=${Array.from({ length: 11 }, (_, i) => `s${i}`).join(',')}`)).status,
    ).toBe(400);
  });
});
