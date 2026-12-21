import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import type { Db } from 'mongodb';
import sharp from 'sharp';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { GuildLogosJob } from '../src/guild-logos/guild-logos.job.js';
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
let images: Server;
let host: string;
let big: Buffer;
/** What the image host answers per path, changed by a test. */
let answers: Record<string, { status: number; body?: Buffer; location?: string }>;
let asked: string[];

const guild = (id: number, logo: string | null) => ({
  id,
  name: `Guild ${id}`,
  searchName: `guild ${id}`,
  faction: 'horde',
  logo,
  region: 'us',
  realm: { slug: 'illidan', name: 'Illidan' },
  updatedAt: new Date(),
});

const job = () => app.app.get(GuildLogosJob);

async function logos(): Promise<Record<number, string | null>> {
  const { access_token } = await anonymousTokens(app);
  const response = await fetch(`${app.url}/search/suggestions?type=pve&q=guild`, {
    headers: { authorization: `Bearer ${access_token}` },
  });
  const body = (await response.json()) as Json;

  return Object.fromEntries(body.guilds.map((g: Json) => [g.id, g.logo]));
}

beforeAll(async () => {
  big = await sharp({
    create: { width: 1000, height: 500, channels: 4, background: '#a335ee' },
  })
    .png()
    .toBuffer();

  images = createServer((req, res) => {
    asked.push(req.url!);
    const answer = answers[req.url!] ?? { status: 404 };
    res.writeHead(answer.status, answer.location ? { location: answer.location } : {});
    res.end(answer.body);
  });
  await new Promise<void>((resolve) => images.listen(0, '127.0.0.1', resolve));
  host = `http://127.0.0.1:${(images.address() as AddressInfo).port}`;

  app = await bootTestApp({
    env: { GUILD_LOGO_HOSTS: '127.0.0.1', SEARCH_CACHE_TTL_SECONDS: '1' },
  });
  ({ db, drop } = await openTestDatabase(app.dbName));
  await db.collection('guilds').createIndex({ searchName: 1 }, { name: 'guild_search' });
});

afterAll(async () => {
  await drop?.();
  await resetRedis(app);
  await app?.close();
  images?.close();
});

beforeEach(async () => {
  await resetRedis(app);
  asked = [];
  answers = { '/big.png': { status: 200, body: big }, '/gone.png': { status: 403 } };
  await db.collection('guilds').deleteMany({});
  await db
    .collection('guilds')
    .insertMany([
      guild(1, `${host}/big.png`),
      guild(2, `${host}/gone.png`),
      guild(3, null),
      guild(4, 'https://elsewhere.example/logo.png'),
      guild(5, `${host}/big.png`),
    ]);
});

describe('guild logos', () => {
  it('answers the originals until a pass has run', async () => {
    expect(await logos()).toEqual({
      1: `${host}/big.png`,
      2: `${host}/gone.png`,
      3: null,
      4: 'https://elsewhere.example/logo.png',
      5: `${host}/big.png`,
    });
  });

  it('serves a small copy, leaves a missing logo out and other hosts alone', async () => {
    expect(await job().runIfDue()).toEqual({ logos: 2, stored: 1, missing: 1, failed: 0 });
    // Each address once, though two guilds share one.
    expect([...asked].sort()).toEqual(['/big.png', '/gone.png']);

    const shown = await logos();
    expect(shown[1]).toMatch(/^http:\/\/localhost:3001\/guild-logos\/[0-9a-f]{32}\.webp$/);
    expect(shown[5]).toBe(shown[1]);
    expect(shown[2]).toBeNull();
    expect(shown[4]).toBe('https://elsewhere.example/logo.png');

    // Without a token, as an <img> asks.
    const image = await fetch(`${app.url}${new URL(shown[1]!).pathname}`);
    expect(image.status).toBe(200);
    expect(image.headers.get('content-type')).toBe('image/webp');
    expect(image.headers.get('cache-control')).toContain('immutable');
    expect(image.headers.get('cross-origin-resource-policy')).toBe('cross-origin');
    const { format, width, height } = await sharp(await image.arrayBuffer()).metadata();
    expect({ format, width, height }).toEqual({ format: 'webp', width: 128, height: 64 });
  });

  it('runs once a day, and again at once for a new logo', async () => {
    await job().runIfDue();
    expect(await job().runIfDue()).toBeNull();

    answers['/new.png'] = { status: 200, body: big };
    await db.collection('guilds').insertOne(guild(6, `${host}/new.png`));
    expect(await job().runIfDue()).toMatchObject({ logos: 3, stored: 2 });
  });

  it('keeps the last copy when a host fails, and is due again', async () => {
    await job().runIfDue();
    const before = await logos();

    answers['/big.png'] = { status: 500 };
    answers['/odd.png'] = { status: 200, body: Buffer.from('<svg/>') };
    answers['/moved.png'] = { status: 302, location: `${host}/big.png` };
    await db
      .collection('guilds')
      .insertMany([guild(6, `${host}/odd.png`), guild(7, `${host}/moved.png`)]);

    expect(await job().runIfDue()).toEqual({ logos: 4, stored: 1, missing: 1, failed: 3 });
    // Not stamped done: the next look runs it again.
    expect(await job().runIfDue()).not.toBeNull();

    await resetSearchCache();
    const after = await logos();
    expect(after[1]).toBe(before[1]);
    // Never copied: the original.
    expect(after[6]).toBe(`${host}/odd.png`);
  });

  it('404 for a name that is no stored logo', async () => {
    for (const file of ['nope.webp', `${'0'.repeat(32)}.webp`, '..%2Fhealth']) {
      expect((await fetch(`${app.url}/guild-logos/${file}`)).status, file).toBe(404);
    }
  });
});

/** The suggestions are cached for a second (`SEARCH_CACHE_TTL_SECONDS`). */
const resetSearchCache = () => new Promise((resolve) => setTimeout(resolve, 1_100));
