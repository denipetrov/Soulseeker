import type { Db } from 'mongodb';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { MplusSeasonResolver } from '../src/pve/shared/mplus-season.resolver.js';
import {
  PVP_SEASONS_RELOAD_COOLDOWN_MS,
  PvpSeasonsService,
} from '../src/pvp/seasons/pvp-seasons.service.js';
import { CacheService } from '../src/redis/cache.service.js';
import { CurrentSeasons } from '../src/seasons/current-seasons.service.js';
import {
  MPLUS_SEASONS_CACHE_KEY,
  MPLUS_SEASONS_RELOAD_COOLDOWN_MS,
  PveCatalogue,
  isOpen,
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

/** Rankwarden records a new live PvP season; `CurrentSeasons` sees it at once. */
async function goLivePvp(seasonId: number): Promise<void> {
  await db.collection('season_state').updateOne(
    { region: 'us' },
    {
      $set: {
        seasonId,
        name: `Season ${seasonId}`,
        startsAt: new Date('2026-08-18T15:00:00Z'),
        endsAt: null,
        observedAt: new Date(),
      },
    },
    { upsert: true },
  );
  (app.app.get(CurrentSeasons) as unknown as { pvp: unknown }).pvp = null;
}

/** As Rankwarden stores Midnight's raids on 16 December 2026, every region alike. */
const raid = (slug: string, bosses: number, start: string, end: string) => ({
  id: slug.length,
  slug,
  name: slug,
  expansionId: 11,
  starts: { us: new Date(start), eu: new Date(start) },
  ends: { us: new Date(end), eu: new Date(end) },
  encounters: Array.from({ length: bosses }, (_, i) => ({
    id: i,
    slug: `${slug}-${i}`,
    name: `${i}`,
  })),
});

beforeAll(async () => {
  app = await bootTestApp();
  ({ db, drop } = await openTestDatabase(app.dbName));
  await db.collection('mplus_seasons').insertOne(season('season-mn-1', '2026-03-03T15:00:00Z'));
  await goLive('season-mn-1');
  await goLivePvp(42);
  await db.collection('raids').insertMany([
    raid('tier-mn-1', 9, '2026-03-17T15:00:00Z', '2026-08-18T15:00:00Z'),
    // In progress, with its announced end.
    raid('the-venomous-abyss', 8, '2026-08-18T15:00:00Z', '2027-02-23T15:00:00Z'),
    raid('the-unbinding-of-kithix', 1, '2026-10-13T15:00:00Z', '2027-02-23T15:00:00Z'),
    // Catalogued ahead of its release, with Raider.io's placeholder end.
    raid('the-worldcore', 8, '2027-02-23T15:00:00Z', '2030-01-01T00:00:00Z'),
    // A new expansion's first raid, announced.
    {
      ...raid('next-expansion-raid', 8, '2027-09-01T15:00:00Z', '2030-01-01T00:00:00Z'),
      expansionId: 12,
    },
  ]);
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

describe('the current raid', () => {
  const at = (iso: string) => Date.parse(iso);

  it('is the open raid with the most bosses, not one catalogued ahead of its release', async () => {
    const catalogue = app.app.get(PveCatalogue);

    expect((await catalogue.currentRaid(at('2026-12-16T12:00:00Z')))?.slug).toBe(
      'the-venomous-abyss',
    );
    expect(
      (await catalogue.currentExpansionRaids(at('2026-12-16T12:00:00Z'))).map((r) => r.slug),
    ).not.toContain('next-expansion-raid');
  });

  it('moves to the next raid on its release day, without a reload', async () => {
    const catalogue = app.app.get(PveCatalogue);

    expect((await catalogue.currentRaid(at('2027-03-01T12:00:00Z')))?.slug).toBe('the-worldcore');
    // Past the placeholder year too: the end is ahead or absent, never compared to 2030.
    expect((await catalogue.currentRaid(at('2027-09-02T12:00:00Z')))?.slug).toBe(
      'next-expansion-raid',
    );
  });

  it('is open from its start until its end, in any region', () => {
    const venomous = {
      starts: { us: '2026-08-18T15:00:00.000Z', eu: '2026-08-19T04:00:00.000Z' },
      ends: { us: '2027-02-23T15:00:00.000Z', eu: null },
    };

    expect(isOpen(venomous, at('2026-08-18T14:00:00Z'))).toBe(false);
    expect(isOpen(venomous, at('2026-08-18T16:00:00Z'))).toBe(true);
    // Ended in the US, still open in Europe (no end there).
    expect(isOpen(venomous, at('2027-03-01T00:00:00Z'))).toBe(true);
    expect(
      isOpen(
        { ...venomous, ends: { us: '2027-02-23T15:00:00.000Z', eu: '2027-02-24T04:00:00.000Z' } },
        at('2027-03-01T00:00:00Z'),
      ),
    ).toBe(false);
  });
});

describe('a PvP rollover before the seasons index expires', () => {
  it('reloads the index once the live season is not its current one', async () => {
    const seasons = app.app.get(PvpSeasonsService);

    expect((await seasons.currentSeason('us'))?.seasonId).toBe(42);
    expect(await seasons.season('us', 43)).toBeNull();

    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + PVP_SEASONS_RELOAD_COOLDOWN_MS });
    await goLivePvp(43);

    expect((await seasons.season('us', 43))?.seasonId).toBe(43);
    expect((await seasons.currentSeason('us'))?.seasonId).toBe(43);
    expect((await seasons.seasons('us')).map((s) => [s.seasonId, s.current])).toEqual([[43, true]]);
    expect((await seasons.list()).seasons.map((s) => s.seasonId)).toEqual([43]);
  });

  it('answers an unknown season from the index, without reading Mongo', async () => {
    const seasons = app.app.get(PvpSeasonsService);
    const setMany = vi.spyOn(app.app.get(CacheService), 'setMany');
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + PVP_SEASONS_RELOAD_COOLDOWN_MS });

    expect(await seasons.season('us', 99)).toBeNull();
    expect(setMany).not.toHaveBeenCalled();
    setMany.mockRestore();
  });

  it('reloads at most once per cooldown while the index lags', async () => {
    const seasons = app.app.get(PvpSeasonsService);
    const setMany = vi.spyOn(app.app.get(CacheService), 'setMany');
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + PVP_SEASONS_RELOAD_COOLDOWN_MS });
    await goLivePvp(44);

    await Promise.all([1, 2, 3].map(() => seasons.currentSeason('us')));
    await seasons.list();
    expect(setMany).toHaveBeenCalledTimes(1);
    setMany.mockRestore();
  });
});
