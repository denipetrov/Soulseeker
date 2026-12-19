import type { Db } from 'mongodb';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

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

const mount = (id: number) => ({
  id,
  name: `Mount ${id}`,
  creatureDisplayId: id * 10,
  image: `https://render.example/${id}.jpg`,
});

/** An achievement as Rankwarden stores it, and so as it is answered. */
const achievement = (achievementId: number | null, name: string, extra: object = {}) => ({
  achievementId,
  name,
  reward: `Seasonal Character Title: ${name}`,
  title: name,
  mount: null,
  item: null,
  ...extra,
});

/** A PvP one: its rank is read from its name (`pvpRewardRankOf`). */
const pvpAchievement = (key: string, achievementId: number, name: string, extra: object = {}) => ({
  ...achievement(achievementId, name, extra),
  rank: { key, division: null },
});

const LIVE_42 = [
  pvpAchievement('rank-one-arena', 62922, 'Venomous Gladiator: Midnight Season 2'),
  pvpAchievement('gladiator', 62930, 'Gladiator: Midnight Season 2', {
    mount: mount(2821),
    item: { id: 275302, name: 'Mount 2821' },
  }),
  pvpAchievement('rank-one-rbg', 62940, 'Hero of the Horde: Venomous'),
];
const ARCHIVED_41 = [
  pvpAchievement('gladiator', 61001, 'Gladiator: Midnight Season 1'),
  pvpAchievement('duelist', 61002, 'Duelist: Midnight Season 1'),
];
/** Season 41 as a region that has not rolled over yet still has it: the archive wins. */
const STALE_41 = [pvpAchievement('gladiator', 61001, 'Gladiator: Midnight Season 1 (stale)')];
/** No gear of its own: its label is its Gladiator title's word. */
const ARCHIVED_39 = [
  pvpAchievement('gladiator', 39001, 'Prized Gladiator'),
  pvpAchievement('rank-one-shuffle', 39002, 'Prized Legend'),
];
/** Owns gear under three labels; its Gladiator title names the right one. */
const ARCHIVED_5 = [pvpAchievement('gladiator', 3336, 'Deadly Gladiator')];
/** A legacy season, written by Rankwarden from its own data: plain "Gladiator", no label. */
const LEGACY_1 = [
  {
    achievementId: null,
    name: 'Gladiator',
    rank: { key: 'gladiator', division: null },
    reward: null,
    title: 'Gladiator',
    mount: mount(169),
    item: null,
  },
];

const archiveSeason = (seasonId: number, region: string, extra: object) => ({
  seasonId,
  region,
  startsAt: null,
  endsAt: null,
  archivedAt: new Date('2026-12-01'),
  ...extra,
});

const ARCHIVE_SEASONS = [
  ...['us', 'eu'].map((region) =>
    archiveSeason(1, region, {
      achievements: LEGACY_1,
      achievementsSource: 'static',
      unarchivable: true,
      expansionId: 1,
    }),
  ),
  archiveSeason(5, 'us', {
    achievements: ARCHIVED_5,
    achievementsSource: 'static',
    unarchivable: true,
    expansionId: 2,
  }),
  archiveSeason(39, 'us', {
    name: 'Player vs. Player (The War Within Season 2)',
    achievements: ARCHIVED_39,
    achievementsSource: 'live',
    expansionId: 10,
  }),
  // Rewards not read yet, and no mounts or gear: not listed.
  archiveSeason(40, 'us', { name: null, expansionId: 10 }),
  // Achievements not read yet, but its Vicious mounts are known: listed, with no label.
  archiveSeason(38, 'us', { name: 'Player vs. Player (The War Within Season 1)', expansionId: 10 }),
  // One region's record has no expansion yet: the other's is taken.
  archiveSeason(41, 'us', {
    name: 'Player vs. Player (Midnight Season 1)',
    achievements: ARCHIVED_41,
    achievementsSource: 'live',
  }),
  archiveSeason(41, 'eu', {
    name: 'Player vs. Player (Midnight Season 1)',
    achievements: ARCHIVED_41,
    achievementsSource: 'live',
    expansionId: 11,
  }),
];

const seasonState = (region: string, seasonId: number, achievements?: object[]) => ({
  region,
  seasonId,
  // Not set yet on the first region: another's is taken.
  ...(region === 'us' ? {} : { expansionId: 11 }),
  name: `Player vs. Player (Midnight Season ${seasonId - 40})`,
  startsAt: new Date('2026-08-18'),
  endsAt: null,
  lastCompletedSeasonId: seasonId - 1,
  observedAt: new Date('2026-12-01'),
  ...(achievements ? { achievements } : {}),
});

/** Rankwarden's `mounts`: stored Horde first, answered Alliance first. */
const vicious = (
  id: number,
  faction: 'ALLIANCE' | 'HORDE' | null,
  seasonId: number | null,
  item: { itemId?: number | null; itemCandidateIds?: number[] } = {},
) => ({
  id,
  type: 'vicious',
  name: `Vicious ${id}`,
  ...item,
  faction,
  creatureDisplayId: id * 10,
  image: `https://render.example/${id}.jpg`,
  seasonId,
  source: 'live',
  addedAt: new Date('2026-12-01'),
});
// 42's pair Blizzard cannot tell apart (candidates stored out of order); 38's
// items are known, 2501's with stale candidates beside it; 2500 was stored
// before Rankwarden read items.
const MOUNTS = [
  vicious(3003, 'HORDE', 42, { itemId: null, itemCandidateIds: [30031, 30021] }),
  vicious(3002, 'ALLIANCE', 42, { itemId: null, itemCandidateIds: [30031, 30021] }),
  vicious(2500, 'ALLIANCE', 38),
  vicious(2501, 'HORDE', 38, { itemId: 25011, itemCandidateIds: [1, 2] }),
  // Sold for a Vicious Saddle: no season's.
  vicious(1000, null, null),
];
const answeredMount = (
  id: number,
  faction: string,
  itemId: number | null = null,
  itemCandidateIds: number[] = [],
) => ({
  id,
  name: `Vicious ${id}`,
  faction,
  itemId,
  itemCandidateIds,
  creatureDisplayId: id * 10,
  image: `https://render.example/${id}.jpg`,
});

/** Rankwarden's `gear`, stored out of class order. */
const gearItem = (
  id: number,
  type: string,
  classes: { id: number; name: string }[],
  seasonIds: number[],
  label: string | null,
  faction: 'ALLIANCE' | 'HORDE' | null = null,
) => ({
  id,
  type,
  name: `Item ${id}`,
  label,
  classes,
  faction,
  seasonIds,
  description: 'Midnight Season 2',
  useText: `Use: Collect the appearances of item ${id}.`,
  addedAt: new Date('2026-12-01'),
});
const DRUID = { id: 11, name: 'Druid' };
const WARRIOR = { id: 1, name: 'Warrior' };
const GEAR = [
  gearItem(5011, 'gladiator-set', [DRUID], [42], 'Venomous'),
  gearItem(5001, 'gladiator-set', [WARRIOR], [42], 'Venomous'),
  gearItem(5111, 'elite-set', [DRUID], [42], 'Venomous'),
  gearItem(5200, 'gladiator-weapons', [], [42], 'Venomous'),
  // One tabard per faction, stored Horde first.
  gearItem(5502, 'gladiator-tabard', [], [42], 'Venomous', 'HORDE'),
  gearItem(5501, 'gladiator-tabard', [], [42], 'Venomous', 'ALLIANCE'),
  // Earned in two seasons: 41's label, and it does not name 42.
  gearItem(5300, 'elite-weapons', [], [41, 42], 'Galactic'),
  // Season 5 wore three tiers: more Hateful than Deadly, and Deadly is its title.
  gearItem(6001, 'gladiator-set', [WARRIOR], [5], 'Hateful'),
  gearItem(6002, 'gladiator-set', [DRUID], [5], 'Hateful'),
  gearItem(6003, 'gladiator-set', [WARRIOR], [5], 'Deadly'),
  // Season 1's plain "Gladiator's" sets outvote the arsenal it shares with Merciless.
  gearItem(7001, 'gladiator-set', [WARRIOR], [1], null),
  gearItem(7002, 'gladiator-set', [DRUID], [1], null),
  // (In 1 and 5 here, so no unseeded season is listed.)
  gearItem(7003, 'gladiator-weapons', [], [1, 5], 'Merciless'),
  // No season's: never a season of its own.
  gearItem(5400, 'gladiator-set', [WARRIOR], [], 'Ragged'),
];
const answeredGear = (
  id: number,
  classes: object[],
  seasonIds: number[],
  faction: string | null = null,
) => ({
  itemId: id,
  name: `Item ${id}`,
  classes,
  seasonIds,
  description: 'Midnight Season 2',
  useText: `Use: Collect the appearances of item ${id}.`,
  faction,
});
// One look per class: the Druid's Elite set replaces its Gladiator one (5011)
// and the Elite arsenal the Gladiator one (5200); the Warrior, with no Elite
// set, keeps its Gladiator set.
const GEAR_42 = {
  gladiatorSets: [answeredGear(5001, [WARRIOR], [42])],
  eliteSets: [answeredGear(5111, [DRUID], [42])],
  gladiatorWeapons: [],
  eliteWeapons: [answeredGear(5300, [], [41, 42])],
  gladiatorTabards: [
    answeredGear(5501, [], [42], 'ALLIANCE'),
    answeredGear(5502, [], [42], 'HORDE'),
  ],
};
const NO_GEAR = {
  gladiatorSets: [],
  eliteSets: [],
  gladiatorWeapons: [],
  eliteWeapons: [],
  gladiatorTabards: [],
};

const SEASON_STATE = [
  seasonState('us', 42, LIVE_42),
  seasonState('eu', 42, LIVE_42),
  seasonState('kr', 42),
  seasonState('tw', 41, STALE_41),
];

const keystone = (id: number, tier: string, season: number) =>
  achievement(id, `Midnight Keystone ${tier}: Season ${season}`);

const MPLUS_SEASONS = [
  {
    slug: 'season-tww-3',
    name: 'TWW Season 3',
    expansionId: 10,
    starts: { us: new Date('2025-08-12') },
    rewards: {
      status: 'ok',
      pvpSeasonId: 40,
      label: 'The War Within Season 3',
      achievements: [achievement(41001, 'The War Within Keystone Master: Season 3')],
      fetchedAt: new Date('2026-03-01'),
      finalised: true,
    },
  },
  {
    slug: 'season-mn-2',
    name: 'MN Season 2',
    expansionId: 11,
    starts: { us: new Date('2026-08-18') },
    rewards: {
      status: 'ok',
      pvpSeasonId: 42,
      label: 'Midnight Season 2',
      achievements: [keystone(62446, 'Conqueror', 2), keystone(62447, 'Master', 2)],
      fetchedAt: new Date('2026-12-01'),
      finalised: false,
      attempts: 0,
    },
  },
  {
    slug: 'season-mn-1',
    name: 'MN Season 1',
    expansionId: 11,
    starts: { us: new Date('2026-03-03') },
    rewards: {
      status: 'ok',
      pvpSeasonId: 41,
      label: 'Midnight Season 1',
      achievements: [keystone(61446, 'Conqueror', 1)],
      fetchedAt: new Date('2026-08-12'),
      finalised: true,
    },
  },
  {
    slug: 'season-bfa-1',
    name: 'BFA Season 1',
    expansionId: 7,
    starts: { us: new Date('2018-09-04') },
    rewards: {
      status: 'missing',
      pvpSeasonId: null,
      label: null,
      achievements: [],
      fetchedAt: new Date('2026-12-01'),
      finalised: true,
    },
  },
  // Not read yet.
  {
    slug: 'season-df-1',
    name: 'DF Season 1',
    expansionId: 9,
    starts: { us: new Date('2022-12-12') },
  },
];

const OPEN = new Date(Date.UTC(2030, 0, 1));
const boss = (id: number, slug: string) => ({ id, slug, name: slug.toUpperCase() });
const feat = (id: number, kind: string, boss: string) => ({
  achievementId: id,
  name: `${kind === 'cutting-edge' ? 'Cutting Edge' : 'Ahead of the Curve'}: ${boss}`,
  kind,
  encounterName: boss,
});
const mountDrop = (encounterId: number | null, itemId: number, mountId: number | null) => ({
  encounterId,
  encounterName: `Boss ${encounterId}`,
  item: { id: itemId, name: `Item ${itemId}` },
  mount: mountId
    ? {
        id: mountId,
        name: `Mount ${mountId}`,
        creatureDisplayId: mountId * 10,
        image: `https://render.example/${mountId}.jpg`,
        // Rankwarden's own, not answered.
        source: 'drop',
      }
    : null,
});

/** Rankwarden's `raids`, with `rewards` as its raid-rewards job writes them. */
const RAIDS = [
  // The raid in progress: open, the most bosses of its expansion.
  {
    id: 16915,
    slug: 'the-venomous-abyss',
    name: 'The Venomous Abyss',
    shortName: 'VA',
    expansionId: 11,
    icon: 'inv_va',
    starts: { us: new Date('2026-08-18') },
    ends: { us: OPEN, eu: OPEN },
    encounters: [boss(1, 'sszorak'), boss(2, 'vexis'), boss(3, 'ulatek')],
    rewards: {
      status: 'ok',
      journalInstanceIds: [1320],
      // Stored out of order.
      achievements: [achievement(63609, 'No Egg Scramble'), achievement(63476, "Mythic: Ula'tek")],
      feats: [
        feat(63651, 'cutting-edge', 'ULATEK'),
        feat(63650, 'ahead-of-the-curve', 'ULATEK'),
        // Without its kind: left out.
        { achievementId: 63652, name: 'Broken' },
      ],
      // The end boss's before the second's; one no boss matched; one with no mount.
      mounts: [mountDrop(3, 9003, 3003), mountDrop(null, 9100, null), mountDrop(2, 9002, 3002)],
      fetchedAt: new Date('2026-12-11'),
      finalised: false,
    },
  },
  // Open, newer, one boss, awarding nothing: not listed.
  {
    id: 17059,
    slug: 'the-unbinding-of-kithix',
    name: "The Unbinding of Kith'ix",
    shortName: null,
    expansionId: 11,
    icon: null,
    starts: { us: new Date('2026-11-10') },
    ends: { us: OPEN },
    encounters: [boss(10, 'kithix')],
    rewards: {
      status: 'ok',
      journalInstanceIds: [1324],
      achievements: [],
      feats: [],
      mounts: [],
      fetchedAt: new Date('2026-12-11'),
      finalised: false,
    },
  },
  {
    id: 16340,
    slug: 'tier-mn-1',
    name: 'MN Tier 1 (VS / DR / MQD)',
    shortName: 'MN1',
    expansionId: 11,
    icon: null,
    starts: { us: new Date('2026-03-03') },
    ends: { us: new Date('2026-08-11') },
    encounters: [boss(20, 'averzian')],
    rewards: {
      status: 'ok',
      journalInstanceIds: [1314, 1307, 1308],
      achievements: [],
      feats: [feat(62001, 'cutting-edge', 'AVERZIAN')],
      mounts: [],
      fetchedAt: new Date('2026-12-11'),
      finalised: true,
    },
  },
  {
    id: 14980,
    slug: 'nerubar-palace',
    name: 'Nerub-ar Palace',
    shortName: 'NP',
    expansionId: 10,
    icon: 'inv_np',
    starts: { us: new Date('2024-09-10') },
    ends: { us: new Date('2025-02-25') },
    encounters: [boss(30, 'queen-ansurek')],
    rewards: {
      status: 'ok',
      journalInstanceIds: [1273],
      achievements: [achievement(40244, 'Mythic: Queen Ansurek')],
      feats: [],
      mounts: [],
      fetchedAt: new Date('2026-12-11'),
      finalised: true,
    },
  },
  // Not read yet: not listed.
  {
    id: 15522,
    slug: 'liberation-of-undermine',
    name: 'Liberation of Undermine',
    shortName: 'LOU',
    expansionId: 10,
    icon: null,
    starts: { us: new Date('2025-03-04') },
    ends: { us: new Date('2025-08-05') },
    encounters: [boss(40, 'gallywix')],
  },
];

const VA = {
  slug: 'the-venomous-abyss',
  name: 'The Venomous Abyss',
  shortName: 'VA',
  expansionId: 11,
  icon: 'inv_va',
};
const MN1 = {
  slug: 'tier-mn-1',
  name: 'MN Tier 1 (VS / DR / MQD)',
  shortName: 'MN1',
  expansionId: 11,
  icon: null,
};
const NP = {
  slug: 'nerubar-palace',
  name: 'Nerub-ar Palace',
  shortName: 'NP',
  expansionId: 10,
  icon: 'inv_np',
};
const answeredDrop = (
  encounterId: number | null,
  encounterSlug: string | null,
  itemId: number,
  mountId: number | null,
) => ({
  encounterId,
  encounterSlug,
  encounterName: `Boss ${encounterId}`,
  item: { id: itemId, name: `Item ${itemId}` },
  mount: mountId
    ? {
        id: mountId,
        name: `Mount ${mountId}`,
        creatureDisplayId: mountId * 10,
        image: `https://render.example/${mountId}.jpg`,
      }
    : null,
});
const VA_REWARDS = {
  ...VA,
  achievements: [achievement(63476, "Mythic: Ula'tek"), achievement(63609, 'No Egg Scramble')],
  feats: [feat(63650, 'ahead-of-the-curve', 'ULATEK'), feat(63651, 'cutting-edge', 'ULATEK')],
  mounts: [
    answeredDrop(2, 'vexis', 9002, 3002),
    answeredDrop(3, 'ulatek', 9003, 3003),
    answeredDrop(null, null, 9100, null),
  ],
  provisional: true,
};

async function get(path: string): Promise<{ status: number; body: Json }> {
  const response = await fetch(`${app.url}${path}`, {
    headers: { authorization: `Bearer ${token}` },
  });

  return { status: response.status, body: (await response.json()) as Json };
}

beforeAll(async () => {
  app = await bootTestApp({ env: { RATE_LIMIT_API_PER_MINUTE: '1000' } });
  ({ db, drop } = await openTestDatabase(app.dbName));

  await db.collection('archive_seasons').insertMany(ARCHIVE_SEASONS.map((s) => ({ ...s })));
  await db.collection('season_state').insertMany(SEASON_STATE.map((s) => ({ ...s })));
  await db.collection('mplus_seasons').insertMany(MPLUS_SEASONS.map((s) => ({ ...s })));
  await db.collection('raids').insertMany(RAIDS.map((r) => ({ ...r })));
  await db.collection('mounts').createIndex({ seasonId: 1, faction: 1 }, { name: 'mount_season' });
  await db.collection('mounts').insertMany(MOUNTS.map((m) => ({ ...m })));
  await db.collection('gear').createIndex({ seasonIds: 1, type: 1 }, { name: 'gear_season' });
  await db.collection('gear').insertMany(GEAR.map((g) => ({ ...g })));
});

afterAll(async () => {
  await drop?.();
  await resetRedis(app);
  await app?.close();
});

beforeEach(async () => {
  await resetRedis(app);
  token = (await anonymousTokens(app)).access_token;
});

describe('GET /pvp/season-rewards', () => {
  it('answers the live season by default, provisional, without the season list', async () => {
    const { status, body } = await get('/pvp/season-rewards');

    expect(status).toBe(200);
    expect(body).toEqual({
      season: {
        seasonId: 42,
        label: 'Venomous',
        expansionId: 11,
        achievements: LIVE_42,
        viciousMounts: [
          answeredMount(3002, 'ALLIANCE', null, [30021, 30031]),
          answeredMount(3003, 'HORDE', null, [30021, 30031]),
        ],
        gear: GEAR_42,
        provisional: true,
      },
      seasons: null,
    });
  });

  it('lists every season with any reward newest first, labelled where anything names it', async () => {
    const { status, body } = await get('/pvp/season-rewards?includeSeasons=true');

    expect(status).toBe(200);
    expect(body.seasons).toEqual([
      // From the gear it owns.
      { seasonId: 42, label: 'Venomous', expansionId: 11 },
      { seasonId: 41, label: 'Galactic', expansionId: 11 },
      // No gear of its own: its Gladiator title's word.
      { seasonId: 39, label: 'Prized', expansionId: 10 },
      // Mounts only, so far: nothing names it.
      { seasonId: 38, label: null, expansionId: 10 },
      // Its title picks Deadly over the more frequent Hateful; season 1 is plain Gladiator.
      { seasonId: 5, label: 'Deadly', expansionId: 2 },
      { seasonId: 1, label: null, expansionId: 1 },
      // And nothing for the set no season names.
    ]);
  });

  it('answers a finished season from the archive, final, over a region still on it', async () => {
    const { status, body } = await get('/pvp/season-rewards?season=41');

    expect(status).toBe(200);
    expect(body.season).toEqual({
      seasonId: 41,
      label: 'Galactic',
      expansionId: 11,
      achievements: ARCHIVED_41,
      viciousMounts: [],
      // The arsenal earned in 41 and 42.
      gear: { ...NO_GEAR, eliteWeapons: [answeredGear(5300, [], [41, 42])] },
      provisional: false,
    });
  });

  it('answers a season whose achievements are not read yet with its mounts', async () => {
    const { status, body } = await get('/pvp/season-rewards?season=38');

    expect(status).toBe(200);
    expect(body.season).toEqual({
      seasonId: 38,
      label: null,
      expansionId: 10,
      achievements: [],
      viciousMounts: [answeredMount(2500, 'ALLIANCE'), answeredMount(2501, 'HORDE', 25011)],
      gear: NO_GEAR,
      provisional: false,
    });
  });

  it('answers a legacy season, its achievement id null', async () => {
    const { body } = await get('/pvp/season-rewards?season=1');

    expect(body.season).toEqual({
      seasonId: 1,
      label: null,
      expansionId: 1,
      achievements: LEGACY_1,
      viciousMounts: [],
      gear: {
        ...NO_GEAR,
        gladiatorSets: [answeredGear(7001, [WARRIOR], [1]), answeredGear(7002, [DRUID], [1])],
        gladiatorWeapons: [answeredGear(7003, [], [1, 5])],
      },
      provisional: false,
    });
  });

  it('sends only the fields it knows, down to the mount', async () => {
    const archive = db.collection('archive_seasons');
    await archive.updateMany(
      { seasonId: 39 },
      {
        $set: {
          'achievements.0.internal': true,
          'achievements.0.mount': { ...mount(5), wagoRow: 7 },
        },
      },
    );

    try {
      const { body } = await get('/pvp/season-rewards?season=39');
      expect((body.season as { achievements: Json[] }).achievements[0]).toEqual({
        ...ARCHIVED_39[0],
        mount: mount(5),
      });
    } finally {
      await archive.updateMany({ seasonId: 39 }, { $set: { achievements: ARCHIVED_39 } });
    }
  });

  it('serves a season from the cache once read', async () => {
    const archive = db.collection('archive_seasons');
    await get('/pvp/season-rewards?season=41');
    await archive.updateMany({ seasonId: 41 }, { $set: { 'achievements.1.title': 'Changed' } });

    try {
      const { body } = await get('/pvp/season-rewards?season=41');
      expect((body.season as { achievements: Json[] }).achievements[1]).toEqual(ARCHIVED_41[1]);
    } finally {
      await archive.updateMany({ seasonId: 41 }, { $set: { achievements: ARCHIVED_41 } });
    }
  });

  it.each(['40', '7'])('answers 404 for season %s, which has no achievements', async (season) => {
    const { status, body } = await get(`/pvp/season-rewards?season=${season}`);

    expect(status).toBe(404);
    expect(body).toMatchObject({ message: `No rewards for PvP season ${season}` });
  });

  it.each(['abc', '0', '-1', '4.5'])('answers 400 for season=%s', async (season) => {
    const { status, body } = await get(`/pvp/season-rewards?season=${season}`);

    expect(status).toBe(400);
    expect(body).toMatchObject({ issues: [{ path: 'season' }] });
  });

  it('answers 400 for an includeSeasons other than true or false', async () => {
    const { status, body } = await get('/pvp/season-rewards?includeSeasons=yes');

    expect(status).toBe(400);
    expect(body).toMatchObject({ issues: [{ path: 'includeSeasons' }] });
  });
});

describe('GET /pve/season-rewards', () => {
  it('answers the newest season by default, provisional until finalised', async () => {
    const { status, body } = await get('/pve/season-rewards');

    expect(status).toBe(200);
    expect(body).toEqual({
      season: {
        slug: 'season-mn-2',
        name: 'MN Season 2',
        label: 'Midnight Season 2',
        expansionId: 11,
        achievements: [keystone(62446, 'Conqueror', 2), keystone(62447, 'Master', 2)],
        pvpSeasonId: 42,
        provisional: true,
      },
      seasons: null,
      raid: null,
      raids: null,
    });
  });

  it('adds the raid in progress and the raids with rewards, newest first', async () => {
    const { status, body } = await get('/pve/season-rewards?raid=current&includeRaids=true');

    expect(status).toBe(200);
    expect(body.season).toMatchObject({ slug: 'season-mn-2' });
    expect(body.raid).toEqual(VA_REWARDS);
    expect(body.raids).toEqual([VA, MN1, NP]);
  });

  it('answers a finished raid by slug, final', async () => {
    const { status, body } = await get('/pve/season-rewards?season=season-mn-1&raid=tier-mn-1');

    expect(status).toBe(200);
    expect(body.season).toMatchObject({ slug: 'season-mn-1' });
    expect(body.raid).toEqual({
      ...MN1,
      achievements: [],
      feats: [feat(62001, 'cutting-edge', 'AVERZIAN')],
      mounts: [],
      provisional: false,
    });
    expect(body.raids).toBeNull();
  });

  it('serves a raid from the cache once read', async () => {
    await get('/pve/season-rewards?raid=nerubar-palace');
    await db
      .collection('raids')
      .updateOne({ slug: 'nerubar-palace' }, { $set: { name: 'Renamed' } });

    try {
      const { body } = await get('/pve/season-rewards?raid=nerubar-palace&includeRaids=true');

      expect(body.raid).toMatchObject({ name: 'Nerub-ar Palace' });
      expect(body.raids).toContainEqual(NP);
    } finally {
      await db
        .collection('raids')
        .updateOne({ slug: 'nerubar-palace' }, { $set: { name: 'Nerub-ar Palace' } });
    }
  });

  it.each(['the-unbinding-of-kithix', 'liberation-of-undermine', 'no-such-raid'])(
    'answers 404 for raid %s, which awards nothing',
    async (raid) => {
      const { status, body } = await get(`/pve/season-rewards?raid=${raid}`);

      expect(status).toBe(404);
      expect(body).toMatchObject({ message: `No rewards for raid ${raid}` });
    },
  );

  it.each(['raid=The%20Abyss', 'includeRaids=yes'])('answers 400 for %s', async (query) => {
    const { status, body } = await get(`/pve/season-rewards?${query}`);

    expect(status).toBe(400);
    expect(body).toMatchObject({ issues: [{ path: query.split('=')[0] }] });
  });

  it('takes the newest raid with rewards for current when the raid in progress awards nothing', async () => {
    const va = await db.collection('raids').findOne({ slug: 'the-venomous-abyss' });
    await db
      .collection('raids')
      .updateOne(
        { slug: 'the-venomous-abyss' },
        { $set: { 'rewards.achievements': [], 'rewards.feats': [], 'rewards.mounts': [] } },
      );

    try {
      const { status, body } = await get('/pve/season-rewards?raid=current&includeRaids=true');

      expect(status).toBe(200);
      expect(body.raid).toMatchObject({ slug: 'tier-mn-1' });
      expect(body.raids).toEqual([MN1, NP]);
    } finally {
      await db
        .collection('raids')
        .updateOne({ slug: 'the-venomous-abyss' }, { $set: { rewards: va!.rewards } });
    }
  });

  it('lists the seasons with achievements in the catalogue’s order', async () => {
    const { status, body } = await get(
      '/pve/season-rewards?season=season-tww-3&includeSeasons=true',
    );

    expect(status).toBe(200);
    expect(body.season).toMatchObject({
      slug: 'season-tww-3',
      provisional: false,
      pvpSeasonId: 40,
    });
    expect(body.seasons).toEqual([
      {
        slug: 'season-mn-2',
        name: 'MN Season 2',
        label: 'Midnight Season 2',
        expansionId: 11,
      },
      {
        slug: 'season-mn-1',
        name: 'MN Season 1',
        label: 'Midnight Season 1',
        expansionId: 11,
      },
      {
        slug: 'season-tww-3',
        name: 'TWW Season 3',
        label: 'The War Within Season 3',
        expansionId: 10,
      },
    ]);
  });

  it.each(['season-bfa-1', 'season-df-1', 'season-xx-9'])(
    'answers 404 for %s, which has no achievements',
    async (season) => {
      const { status, body } = await get(`/pve/season-rewards?season=${season}`);

      expect(status).toBe(404);
      expect(body).toMatchObject({ message: `No rewards for Mythic+ season ${season}` });
    },
  );

  it('answers 400 for a season that is not a slug', async () => {
    const { status, body } = await get('/pve/season-rewards?season=Season%20MN%202');

    expect(status).toBe(400);
    expect(body).toMatchObject({ issues: [{ path: 'season' }] });
  });
});

describe('with no rewards stored', () => {
  beforeAll(async () => {
    await db.collection('archive_seasons').updateMany({}, { $unset: { achievements: '' } });
    await db.collection('season_state').updateMany({}, { $unset: { achievements: '' } });
    await db.collection('mplus_seasons').updateMany({}, { $unset: { rewards: '' } });
    await db.collection('raids').updateMany({}, { $unset: { rewards: '' } });
    await db.collection('mounts').deleteMany({});
    await db.collection('gear').deleteMany({});
  });

  it.each([
    ['/pvp/season-rewards', 'No PvP season has rewards yet'],
    ['/pve/season-rewards', 'No Mythic+ season has rewards yet'],
  ])('%s answers 404', async (path, message) => {
    const { status, body } = await get(path);

    expect(status).toBe(404);
    expect(body).toMatchObject({ message });
  });
});
