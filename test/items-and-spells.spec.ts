import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { PvpTalentsJob } from '../src/specs/pvp-talents.job.js';
import { pvpTalentIcon, pvpTalentName, usePvpTalentData } from '../src/specs/pvp-talents.js';
import {
  anonymousTokens,
  bootTestApp,
  resetRedis,
  type Json,
  type TestApp,
} from './support/app.js';
import type { Route } from './support/fake-upstream.js';

let app: TestApp;
let token: string;
let failItems = false;
let failTalents = false;

const RENDER = 'https://render.worldofwarcraft.com/us/icons/56';
const NAMES: Record<string, Record<string, string>> = {
  'item/100': { en_US: 'Bracers', de_DE: 'Armschienen' },
  'item/101': { en_US: 'Belt' },
  'spell/200': { en_US: 'Life and Death', de_DE: 'Leben und Tod' },
};
/** One talent of two specs (one spell), and one Blizzard has no icon for. */
const TALENTS = [
  { id: 40, name: NAMES['spell/200'], spell: 200 },
  { id: 41, name: NAMES['spell/200'], spell: 200 },
  { id: 42, name: { en_US: 'Bare' }, spell: 201 },
];

const fakeBlizzard: Route = (request) => {
  const path = request.path.replace(/^\/blizzard\/\w+\/data\/wow\//, '');
  if (path === 'pvp-talent/index') {
    return {
      status: 200,
      body: { pvp_talents: TALENTS.map(({ id, name }) => ({ id, name })) },
    };
  }
  const talent = /^pvp-talent\/(\d+)$/.exec(path);
  if (talent) {
    if (failTalents) return { status: 500, body: {} };
    const { id, spell } = TALENTS.find((entry) => entry.id === Number(talent[1]))!;
    return { status: 200, body: { id, spell: { id: spell, name: 'x' } } };
  }
  const media = /^media\/((?:item|spell)\/(\d+))$/.exec(path);
  if (media) {
    return NAMES[media[1]!]
      ? { status: 200, body: { assets: [{ key: 'icon', value: `${RENDER}/${media[2]}.jpg` }] } }
      : { status: 404, body: {} };
  }
  if (/^(item|spell)\/\d+$/.test(path)) {
    if (failItems) return { status: 500, body: {} };
    return NAMES[path]
      ? { status: 200, body: { id: Number(path.split('/')[1]), name: NAMES[path] } }
      : { status: 404, body: {} };
  }
  return undefined;
};

async function get(path: string): Promise<{ status: number; body: Json }> {
  const response = await fetch(`${app.url}${path}`, {
    headers: { authorization: `Bearer ${token}` },
  });
  return { status: response.status, body: (await response.json()) as Json };
}
const asked = () => app.upstream.requestsTo('/blizzard').length;

beforeAll(async () => {
  app = await bootTestApp({ env: { ITEMS_AND_SPELLS_LOOKUPS_PER_HOUR: '5' } });
});

afterAll(async () => {
  usePvpTalentData(null);
  await resetRedis(app);
  await app?.close();
});

beforeEach(async () => {
  usePvpTalentData(null);
  failItems = false;
  failTalents = false;
  await resetRedis(app);
  app.upstream.reset();
  app.upstream.route(fakeBlizzard);
  token = (await anonymousTokens(app)).access_token;
});

describe('GET /items-and-spells', () => {
  it('names items and spells in the language asked, in the order asked', async () => {
    const { status, body } = await get('/items-and-spells?items=101,100&spells=200&locale=de_DE');

    expect(status).toBe(200);
    expect(body).toEqual({
      locale: 'de_DE',
      items: [
        // Not translated: English.
        { id: 101, name: 'Belt', iconUrl: `${RENDER}/101.jpg` },
        { id: 100, name: 'Armschienen', iconUrl: `${RENDER}/100.jpg` },
      ],
      spells: [{ id: 200, name: 'Leben und Tod', iconUrl: `${RENDER}/200.jpg` }],
      complete: true,
    });
  });

  it('asks Blizzard once per id, whatever the language, unknown ids included', async () => {
    await get('/items-and-spells?items=100,999');
    const first = asked();
    // Name and icon for the one, only the name for the one it does not have.
    expect(first).toBe(3);

    const { body } = await get('/items-and-spells?items=100,999&locale=de_DE');
    expect(asked()).toBe(first);
    expect(body.items[1]).toEqual({ id: 999, name: null, iconUrl: null });
    expect(body.complete).toBe(true);
  });

  it('leaves out what it could not read now, and asks again next time', async () => {
    await get('/items-and-spells?items=100');
    failItems = true;
    const { status, body } = await get('/items-and-spells?items=100,101');
    expect(status).toBe(200);
    expect(body).toMatchObject({ items: [{ id: 100 }], complete: false });
    expect(body.items).toHaveLength(1);

    failItems = false;
    expect((await get('/items-and-spells?items=100,101')).body.complete).toBe(true);
  });

  it('stops asking Blizzard at the hourly ceiling, still serving what it holds', async () => {
    await get('/items-and-spells?items=100');
    await get('/items-and-spells?items=900,901,902,903');
    const spent = asked();

    const { body } = await get('/items-and-spells?items=100,101');
    expect(asked()).toBe(spent);
    expect(body).toMatchObject({ items: [{ id: 100 }], complete: false });
  });

  it('400 without ids, with a bad one, or too many', async () => {
    const many = Array.from({ length: 61 }, (_, i) => i + 1).join(',');
    for (const query of ['', 'items=abc', 'items=1,-2', `items=${many}`, 'items=1&locale=xx_XX']) {
      expect((await get(`/items-and-spells?${query}`)).status, query).toBe(400);
    }
    expect(asked()).toBe(0);
  });
});

describe('PvpTalentsJob', () => {
  it('reads every talent once a day; other replicas take what it stored', async () => {
    const job = app.app.get(PvpTalentsJob);
    expect(pvpTalentIcon(40, 200)).toBeNull();
    expect(pvpTalentName(40, 'de_DE', 'Life and Death')).toBe('Life and Death');

    await job.check();
    // The index, three records, two spells' icons.
    expect(asked()).toBe(6);
    expect(pvpTalentName(40, 'de_DE', 'x')).toBe('Leben und Tod');
    expect(pvpTalentIcon(41, 200)).toBe(`${RENDER}/200.jpg`);
    // A row without its spell: found by the talent.
    expect(pvpTalentIcon(41, null)).toBe(`${RENDER}/200.jpg`);
    expect(pvpTalentIcon(42, 201)).toBeNull();

    usePvpTalentData(null);
    expect(await job.check()).toBeNull();
    expect(asked()).toBe(6);
    expect(pvpTalentIcon(40, 200)).toBe(`${RENDER}/200.jpg`);
  });

  it('is due again after a pass that failed', async () => {
    const job = app.app.get(PvpTalentsJob);
    failTalents = true;
    await expect(job.check()).rejects.toThrow();

    failTalents = false;
    expect(await job.check()).not.toBeNull();
  });
});

describe('GET /site-values', () => {
  it('gives the limits the validation uses', async () => {
    const { status, body } = await get('/site-values');

    expect(status).toBe(200);
    expect(body).toMatchObject({
      lfg: {
        bracketCapacity: { '2v2': 1, '3v3': 2, rbg: 9 },
        maxDungeons: 12,
        maxSlotHours: 24,
        raidSize: { min: 2, max: 30, mythicMax: 20 },
        keyLevel: { min: 2, max: 40 },
      },
      representationRatings: [1500, 1800, 2100, 2300, 2700],
      mplusArchive: { region: 2000, world: 10000 },
    });
  });

  it('needs an access token', async () => {
    expect((await fetch(`${app.url}/site-values`)).status).toBe(401);
    expect((await fetch(`${app.url}/items-and-spells?items=1`)).status).toBe(401);
  });
});
