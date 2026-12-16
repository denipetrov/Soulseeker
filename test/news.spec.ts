import type { Db } from 'mongodb';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { RedisService } from '../src/redis/redis.service.js';
import { FORUM_CATEGORIES_CACHE_KEY } from '../src/news/news.service.js';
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

/** 25 posts, ids 1001…1025, every fifth in category 17 and the rest in 171. */
const POSTS = Array.from({ length: 25 }, (_, index) => {
  const id = 1001 + index;
  return {
    id,
    topicId: 5000 + id,
    topicTitle: `Topic ${id}`,
    topicSlug: `topic-${id}`,
    url: `/t/topic-${id}/${5000 + id}/1`,
    postsCount: 3,
    name: 'Kaivax',
    categoryId: id % 5 === 0 ? 17 : 171,
    postType: 1,
    // The oldest five were stored before Rankwarden kept the date.
    ...(id > 1005 ? { createdAt: new Date(Date.UTC(2026, 11, 1, 0, id - 1000)) } : {}),
  };
});

const NEWEST = 1025;
const GONE = 1024;
const BROKEN = 1023;
const DELETED = 1022;
const UNDATED = 1003;

/** The forum's `posts/<id>.json`: what is kept, and some of what is not. */
const forumPost = (id: number) => ({
  id,
  name: 'Kaivax',
  username: 'Kaivax',
  avatar_template: '/forum/user_avatar/forums/kaivax/{size}/948_2.png',
  created_at: '2026-11-30T10:00:00.000Z',
  updated_at: '2026-12-02T10:00:00.000Z',
  cooked:
    '<p><strong>Hotfixes</strong> — see <a href="/forum/t/older/1/1">older</a>.</p>' +
    '<img src="//cdn.example/a.png">',
  raw: '**Hotfixes** — see [older](/forum/t/older/1/1).',
  post_number: 1,
  topic_id: 5000 + id,
  topic_slug: `topic-${id}`,
  reply_count: 7,
  user_title: 'Community Manager',
  can_edit: false,
  reads: 99,
  deleted_at: id === DELETED ? '2026-12-03T00:00:00.000Z' : null,
  hidden: false,
});

const requests = () => app.upstream.requestsTo('/forum/');

async function get(path: string): Promise<{ status: number; body: Json }> {
  const response = await fetch(`${app.url}${path}`, {
    headers: { authorization: `Bearer ${token}` },
  });

  return { status: response.status, body: (await response.json()) as Json };
}

beforeAll(async () => {
  app = await bootTestApp({
    env: { RATE_LIMIT_API_PER_MINUTE: '1000', FORUM_RETRY_LIMIT: '0' },
  });
  ({ db, drop } = await openTestDatabase(app.dbName));

  const posts = db.collection('forum_posts');
  await posts.createIndex({ id: 1 }, { name: 'forum_post_id', unique: true });
  await posts.createIndex({ categoryId: 1, id: -1 }, { name: 'forum_post_category' });
  await posts.insertMany(POSTS.map((post) => ({ ...post })));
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
    const match = /^\/forum\/posts\/(\d+)\.json$/.exec(request.path);
    if (!match) return undefined;
    const id = Number(match[1]);
    if (id === GONE) return { status: 404, body: { errors: ['not found'] } };
    if (id === BROKEN) return { status: 500, body: {} };
    return { status: 200, body: forumPost(id) };
  });
  token = (await anonymousTokens(app)).access_token;
});

describe('GET /news/forum-posts', () => {
  it('answers the newest twenty first, with absolute urls and the total', async () => {
    const { status, body } = await get('/news/forum-posts');

    expect(status).toBe(200);
    expect(body).toMatchObject({ categoryId: null, page: 1, pageSize: 20, total: 25 });
    expect(body.totalPages).toBe(2);
    expect(body.posts.map((post: Json) => post.id)).toEqual(
      Array.from({ length: 20 }, (_, index) => NEWEST - index),
    );
    expect(body.posts[0]).toEqual({
      id: NEWEST,
      topicId: 5000 + NEWEST,
      topicTitle: `Topic ${NEWEST}`,
      topicSlug: `topic-${NEWEST}`,
      url: `${app.upstream.url}/forum/t/topic-${NEWEST}/${5000 + NEWEST}/1`,
      postsCount: 3,
      author: 'Kaivax',
      categoryId: 17,
      postType: 1,
      createdAt: '2026-12-01T00:25:00.000Z',
    });
    expect(requests()).toHaveLength(0);
  });

  it('pages on, with a null createdAt where none was stored', async () => {
    const { body } = await get('/news/forum-posts?page=2');

    expect(body.posts.map((post: Json) => post.id)).toEqual([1005, 1004, 1003, 1002, 1001]);
    expect(body.posts.find((post: Json) => post.id === UNDATED).createdAt).toBeNull();
  });

  it('narrows to one category', async () => {
    const { body } = await get('/news/forum-posts?categoryId=17&pageSize=3');

    expect(body).toMatchObject({ categoryId: 17, pageSize: 3, total: 5, totalPages: 2 });
    expect(body.posts.map((post: Json) => post.id)).toEqual([1025, 1020, 1015]);
  });

  it('refuses a page size over the ceiling', async () => {
    const { status } = await get('/news/forum-posts?pageSize=101');

    expect(status).toBe(400);
  });
});

describe('GET /news/forum-post', () => {
  it('answers the stored preview with the forum’s text, links made absolute', async () => {
    const { status, body } = await get(`/news/forum-post?id=${NEWEST}`);
    const origin = app.upstream.url;

    expect(status).toBe(200);
    expect(body).toEqual({
      id: NEWEST,
      topicId: 5000 + NEWEST,
      topicTitle: `Topic ${NEWEST}`,
      topicSlug: `topic-${NEWEST}`,
      url: `${origin}/forum/t/topic-${NEWEST}/${5000 + NEWEST}/1`,
      postsCount: 3,
      author: 'Kaivax',
      categoryId: 17,
      postType: 1,
      createdAt: '2026-12-01T00:25:00.000Z',
      postNumber: 1,
      updatedAt: '2026-12-02T10:00:00.000Z',
      authorTitle: 'Community Manager',
      avatarUrl: `${origin}/forum/user_avatar/forums/kaivax/120/948_2.png`,
      html:
        `<p><strong>Hotfixes</strong> — see <a href="${origin}/forum/t/older/1/1">older</a>.</p>` +
        '<img src="https://cdn.example/a.png">',
      markdown: '**Hotfixes** — see [older](/forum/t/older/1/1).',
      replyCount: 7,
      fetchedAt: expect.any(String),
    });
    expect(requests().map((request) => request.path)).toEqual([`/forum/posts/${NEWEST}.json`]);
  });

  it('serves the post from Redis the second time', async () => {
    await get(`/news/forum-post?id=${NEWEST}`);
    const { status } = await get(`/news/forum-post?id=${NEWEST}`);

    expect(status).toBe(200);
    expect(requests()).toHaveLength(1);
  });

  it('takes the forum’s date for a post stored without one', async () => {
    const { body } = await get(`/news/forum-post?id=${UNDATED}`);

    expect(body.createdAt).toBe('2026-11-30T10:00:00.000Z');
  });

  it('is a 404 for a post not on the list, without asking the forum', async () => {
    const { status } = await get('/news/forum-post?id=999');

    expect(status).toBe(404);
    expect(requests()).toHaveLength(0);
  });

  it('is a 404, not cached past a few seconds, for a post the forum no longer has', async () => {
    expect((await get(`/news/forum-post?id=${GONE}`)).status).toBe(404);
    // Within FLIGHT_NONE_MS every replica answers from the "found nothing" marker.
    expect((await get(`/news/forum-post?id=${GONE}`)).status).toBe(404);
    expect(requests()).toHaveLength(1);

    // Once it expires, the forum is asked again.
    const redis = app.app.get(RedisService);
    for await (const keys of redis.client.scanIterator({ MATCH: redis.key('flight-none', '*') })) {
      if (keys.length > 0) await redis.client.del(keys);
    }
    expect((await get(`/news/forum-post?id=${GONE}`)).status).toBe(404);
    expect(requests()).toHaveLength(2);
  });

  it('is a 404 for a post the forum shows as deleted', async () => {
    expect((await get(`/news/forum-post?id=${DELETED}`)).status).toBe(404);
  });

  it('is a 502 when the forum fails', async () => {
    expect((await get(`/news/forum-post?id=${BROKEN}`)).status).toBe(502);
  });

  it('refuses a missing id', async () => {
    const { status, body } = await get('/news/forum-post');

    expect(status).toBe(400);
    expect(JSON.stringify(body)).toContain('is required');
  });
});

describe('GET /news/categories', () => {
  const SITE = {
    default_locale: 'en',
    categories: [
      {
        id: 171,
        name: 'Blizzard Tracker',
        slug: 'blizzard-tracker',
        color: '0088CC',
        text_color: 'FFFFFF',
        position: 3,
        description_text: 'Posts by Blizzard.',
      },
      { id: 5, name: 'General', slug: 'general', color: '25AAE2', text_color: 'FFF', position: 1 },
      {
        id: 40,
        name: 'Arena',
        slug: 'arena',
        color: '',
        text_color: null,
        position: 2,
        parent_category_id: 5,
      },
    ],
  };

  it("lists the forum's categories in its order, with parents and colours, a day in Redis", async () => {
    app.upstream.route((request) =>
      request.path === '/forum/site.json' ? { status: 200, body: SITE } : undefined,
    );

    const { status, body } = await get('/news/categories');

    expect(status).toBe(200);
    expect(body).toEqual({
      categories: [
        {
          id: 5,
          name: 'General',
          slug: 'general',
          parentId: null,
          color: '#25aae2',
          textColor: '#fff',
          position: 1,
        },
        {
          id: 40,
          name: 'Arena',
          slug: 'arena',
          parentId: 5,
          color: null,
          textColor: null,
          position: 2,
        },
        {
          id: 171,
          name: 'Blizzard Tracker',
          slug: 'blizzard-tracker',
          parentId: null,
          color: '#0088cc',
          textColor: '#ffffff',
          position: 3,
        },
      ],
    });

    expect((await get('/news/categories')).status).toBe(200);
    expect(requests()).toHaveLength(1);
    const redis = app.app.get(RedisService);
    expect(await redis.client.ttl(redis.key('cache', FORUM_CATEGORIES_CACHE_KEY))).toBeGreaterThan(
      86_000,
    );
  });

  it('is a 502 when the forum fails', async () => {
    app.upstream.route((request) =>
      request.path === '/forum/site.json' ? { status: 500, body: {} } : undefined,
    );

    expect((await get('/news/categories')).status).toBe(502);
  });

  it('needs an access token', async () => {
    expect((await fetch(`${app.url}/news/categories`)).status).toBe(401);
  });
});
