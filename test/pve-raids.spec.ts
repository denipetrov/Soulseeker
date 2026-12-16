import type { Db } from 'mongodb';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { PveCatalogue } from '../src/seasons/pve-catalogue.service.js';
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

const OPEN = new Date('2030-01-01T00:00:00Z');

async function raids(): Promise<{ status: number; body: Json }> {
  const response = await fetch(`${app.url}/pve/raids`, {
    headers: { authorization: `Bearer ${token}` },
  });

  return { status: response.status, body: (await response.json()) as Json };
}

beforeAll(async () => {
  app = await bootTestApp({
    env: { RATE_LIMIT_API_PER_MINUTE: '1000' },
  });
  await resetRedis(app);
  ({ db, drop } = await openTestDatabase(app.dbName));

  await db.collection('raids').insertMany([
    {
      id: 1273,
      slug: 'nerubar-palace',
      name: 'Nerub-ar Palace',
      shortName: 'NP',
      icon: 'inv_achievement_raid_nerubarpalace',
      expansionId: 10,
      starts: { us: new Date('2024-09-10T15:00:00Z'), eu: new Date('2024-09-11T04:00:00Z') },
      ends: { us: new Date('2025-02-25T15:00:00Z'), eu: new Date('2025-02-26T04:00:00Z') },
      encounters: [
        { id: 2902, slug: 'ulgrax-the-devourer', name: 'Ulgrax the Devourer' },
        { id: 2922, slug: 'queen-ansurek', name: 'Queen Ansurek' },
      ],
      catalogueUpdatedAt: new Date(),
      // Rankings: never part of the answer.
      guilds: { world: { mythic: [{ rank: 1, guildId: 7 }] } },
    },
    {
      id: 17059,
      slug: 'the-unbinding-of-kithix',
      name: "The Unbinding of Kith'ix",
      shortName: 'UOK',
      icon: '8039569',
      expansionId: 11,
      starts: { us: new Date('2026-10-13T15:00:00Z') },
      ends: { us: OPEN },
      encounters: [{ id: 197189, slug: 'kithix', name: "Kith'ix" }],
      catalogueUpdatedAt: new Date(),
    },
    {
      id: 8638,
      slug: 'the-emerald-nightmare',
      name: 'The Emerald Nightmare',
      shortName: 'EN',
      icon: null,
      expansionId: 6,
      starts: { us: new Date('2016-09-20T15:00:00Z') },
      ends: { us: new Date('2016-11-15T15:00:00Z') },
      encounters: [],
      catalogueUpdatedAt: new Date(),
    },
    {
      id: 14030,
      slug: 'vault-of-the-incarnates',
      name: 'Vault of the Incarnates',
      shortName: 'VOTI',
      icon: null,
      expansionId: 9,
      starts: { us: new Date('2022-12-13T15:00:00Z') },
      ends: { us: new Date('2023-05-09T15:00:00Z') },
      encounters: [],
      catalogueUpdatedAt: new Date(),
    },
    {
      id: 14031,
      slug: 'awakened-vault-of-the-incarnates',
      name: 'Awakened Vault of the Incarnates',
      shortName: 'AVOTI',
      icon: null,
      expansionId: 9,
      starts: { us: new Date('2024-04-23T15:00:00Z') },
      ends: { us: new Date('2024-05-07T15:00:00Z') },
      encounters: [],
      catalogueUpdatedAt: new Date(),
    },
    {
      // Its original has left the catalogue.
      id: 13224,
      slug: 'fated-castle-nathria',
      name: 'Fated Castle Nathria',
      shortName: 'FCN',
      icon: null,
      expansionId: 8,
      starts: { us: new Date('2022-08-02T15:00:00Z') },
      ends: { us: new Date('2022-10-25T15:00:00Z') },
      encounters: [],
      catalogueUpdatedAt: new Date(),
    },
  ]);

  token = (await anonymousTokens(app)).access_token;
});

afterAll(async () => {
  await drop?.();
  await resetRedis(app);
  await app?.close();
});

describe('GET /pve/raids', () => {
  it('lists every raid, newest first, with its bosses, icon and regional dates', async () => {
    const { status, body } = await raids();

    expect(status).toBe(200);
    expect(body.raids.map((raid: Json) => raid.slug)).toEqual([
      'the-unbinding-of-kithix',
      'nerubar-palace',
      'awakened-vault-of-the-incarnates',
      'vault-of-the-incarnates',
      'fated-castle-nathria',
      'the-emerald-nightmare',
    ]);
    expect(body.raids[1]).toEqual({
      slug: 'nerubar-palace',
      name: 'Nerub-ar Palace',
      shortName: 'NP',
      expansionId: 10,
      icon: 'inv_achievement_raid_nerubarpalace',
      current: false,
      rerelease: false,
      originalSlug: null,
      starts: { us: '2024-09-10T15:00:00.000Z', eu: '2024-09-11T04:00:00.000Z' },
      ends: { us: '2025-02-25T15:00:00.000Z', eu: '2025-02-26T04:00:00.000Z' },
      encounters: [
        { id: 2902, slug: 'ulgrax-the-devourer', name: 'Ulgrax the Devourer', iconUrl: null },
        { id: 2922, slug: 'queen-ansurek', name: 'Queen Ansurek', iconUrl: null },
      ],
    });
  });

  it('gives a raid still open a null end, and an old one a null icon', async () => {
    const { body } = await raids();

    expect(body.raids[0]).toMatchObject({ icon: '8039569', ends: { us: null } });
    expect(body.raids[5]).toMatchObject({ icon: null, ends: { us: '2016-11-15T15:00:00.000Z' } });
  });

  it('marks the raid in progress, and each re-release with its original', async () => {
    const { body } = await raids();
    const flags = Object.fromEntries(
      body.raids.map((raid: Json) => [
        raid.slug,
        { current: raid.current, rerelease: raid.rerelease, originalSlug: raid.originalSlug },
      ]),
    );

    expect(flags).toEqual({
      'the-unbinding-of-kithix': { current: true, rerelease: false, originalSlug: null },
      'nerubar-palace': { current: false, rerelease: false, originalSlug: null },
      'awakened-vault-of-the-incarnates': {
        current: false,
        rerelease: true,
        originalSlug: 'vault-of-the-incarnates',
      },
      'vault-of-the-incarnates': { current: false, rerelease: false, originalSlug: null },
      'fated-castle-nathria': { current: false, rerelease: true, originalSlug: null },
      'the-emerald-nightmare': { current: false, rerelease: false, originalSlug: null },
    });
  });

  it('503 when the raids are neither cached nor readable', async () => {
    const spy = vi
      .spyOn(app.app.get(PveCatalogue), 'raids')
      .mockRejectedValueOnce(new Error('connection refused'));

    const { status, body } = await raids();
    spy.mockRestore();

    expect(status).toBe(503);
    expect(body.message).toBe('The raid catalogue is not available');
  });

  it('needs an access token', async () => {
    expect((await fetch(`${app.url}/pve/raids`)).status).toBe(401);
  });
});
