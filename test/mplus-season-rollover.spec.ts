import type { Db } from 'mongodb';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { MplusSeasonResolver } from '../src/pve/shared/mplus-season.resolver.js';
import { CacheService } from '../src/redis/cache.service.js';
import { CurrentSeasons } from '../src/seasons/current-seasons.service.js';
import {
  MPLUS_SEASONS_CACHE_KEY,
  MPLUS_SEASONS_RELOAD_COOLDOWN_MS,
  PveCatalogue,
} from '../src/seasons/pve-catalogue.service.js';
import { bootTestApp, type TestApp } from './support/app.js';
import { openTestDatabase } from './support/database.js';

let app: TestApp;
let db: Db;
let drop: () => Promise<void>;

const season = (slug: string, start: string) => ({
  slug,
  name: slug,
  expansionId: 11,
  starts: { us: new Date(start) },
  dungeonIds: [],
});

/** Rankwarden records a new live season; `CurrentSeasons` sees it at once, not a minute later. */
async function goLive(slug: string): Promise<void> {
  await db
    .collection('mplus_season_state')
    .updateOne({ region: 'us' }, { $set: { season: slug } }, { upsert: true });
  (app.app.get(CurrentSeasons) as unknown as { mplus: unknown }).mplus = null;
}

beforeAll(async () => {
  app = await bootTestApp();
  ({ db, drop } = await openTestDatabase(app.dbName));
  await db.collection('mplus_seasons').insertOne(season('season-mn-1', '2026-03-03T15:00:00Z'));
  await goLive('season-mn-1');
});

afterAll(async () => {
  vi.useRealTimers();
  await drop();
  await app.close();
});

describe('a Mythic+ rollover before the catalogue expires', () => {
  it('reloads the catalogue once a live season is missing from it, for every replica', async () => {
    const catalogue = app.app.get(PveCatalogue);
    const resolver = app.app.get(MplusSeasonResolver);

    // The catalogue is stored with the old season only, for a day.
    expect(await catalogue.mplusSeasonSlugs()).toEqual(['season-mn-1']);

    await db.collection('mplus_seasons').insertOne(season('season-mn-2', '2026-09-01T15:00:00Z'));
    await goLive('season-mn-2');

    await expect(resolver.resolve('us', 'current')).resolves.toEqual({
      slug: 'season-mn-2',
      live: true,
    });
    await expect(resolver.resolve('world', 'current')).resolves.toEqual({
      slug: 'season-mn-2',
      live: true,
    });
    // Stored again, so the other replicas see it too.
    const stored = await app.app.get(CacheService).get<{ slug: string }[]>(MPLUS_SEASONS_CACHE_KEY);
    expect(stored?.map((s) => s.slug)).toEqual(['season-mn-2', 'season-mn-1']);
  });

  it('reads Mongo at most once per cooldown while the live season is still uncatalogued', async () => {
    const catalogue = app.app.get(PveCatalogue);
    const resolver = app.app.get(MplusSeasonResolver);
    const set = vi.spyOn(app.app.get(CacheService), 'set');
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + MPLUS_SEASONS_RELOAD_COOLDOWN_MS });

    // Rankwarden has the new season live but not catalogued yet.
    await goLive('season-mn-3');
    const failures = await Promise.all(
      [1, 2, 3].map(() => resolver.resolve('us', 'current').catch((error: Error) => error)),
    );
    expect(failures.map((error) => (error as Error).message)).toEqual(
      Array(3).fill('No Mythic+ season season-mn-3 in the catalogue'),
    );
    await resolver.resolve('us', 'current').catch(() => undefined);
    expect(set.mock.calls.filter(([key]) => key === MPLUS_SEASONS_CACHE_KEY)).toHaveLength(1);

    // Once catalogued, the next reload after the cooldown picks it up.
    await db.collection('mplus_seasons').insertOne(season('season-mn-3', '2027-03-02T15:00:00Z'));
    vi.setSystemTime(Date.now() + MPLUS_SEASONS_RELOAD_COOLDOWN_MS);
    await expect(resolver.resolve('us', 'current')).resolves.toEqual({
      slug: 'season-mn-3',
      live: true,
    });
    expect(await catalogue.mplusSeasonSlugs()).toEqual([
      'season-mn-3',
      'season-mn-2',
      'season-mn-1',
    ]);
    set.mockRestore();
  });

  it('never reloads for a slug a caller asks for', async () => {
    const set = vi.spyOn(app.app.get(CacheService), 'set');
    vi.setSystemTime(Date.now() + MPLUS_SEASONS_RELOAD_COOLDOWN_MS);

    await expect(app.app.get(MplusSeasonResolver).resolve('us', 'season-nope')).rejects.toThrow(
      'No Mythic+ season season-nope in the catalogue',
    );
    expect(set.mock.calls.filter(([key]) => key === MPLUS_SEASONS_CACHE_KEY)).toHaveLength(0);
    set.mockRestore();
  });
});
