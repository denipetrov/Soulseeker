import type { Db } from 'mongodb';
import { searchNameOf } from '@denipetrov/spirit-link/search';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { RaiderIoBudget } from '../src/common/quota/budgets.js';
import { CacheService } from '../src/redis/cache.service.js';
import type { RecordedRequest } from './support/fake-upstream.js';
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

const FULL_KEY = 'pve:character:us:demon-soul:manongauz:full';

const BASE = {
  name: 'Manongauz',
  race: 'Human',
  class: 'Paladin',
  active_spec_name: 'Holy',
  active_spec_role: 'HEALING',
  gender: 'female',
  faction: 'alliance',
  region: 'us',
  realm: 'Demon Soul',
  thumbnail_url: 'https://render/avatar.jpg',
};

const RUN = {
  dungeon: 'Temple of Sethraliss',
  short_name: 'TOS',
  mythic_level: 14,
  completed_at: '2026-09-21T00:42:59.000Z',
  clear_time_ms: 1736151,
  keystone_run_id: 14738020,
  par_time_ms: 1920999,
  num_keystone_upgrades: 1,
  zone_id: 9527,
  score: 398.6,
  affixes: [
    { id: 10, name: 'Fortified', icon_url: 'https://cdn/f.jpg', wowhead_url: 'https://w/10' },
  ],
  url: 'https://raider.io/mythic-plus-runs/season-mn-2/14738020-14-temple-of-sethraliss',
  spec: { id: 65, name: 'Holy' },
  role: 'healer',
};

/** What Raider.io answers for each field Soulseeker asks for. */
function answerFor(field: string): Record<string, unknown> {
  const [name, ...args] = field.split(':');
  const season = args[0] === 'current' ? 'season-mn-2' : args[0];

  switch (name) {
    case 'gear':
      return {
        gear: {
          item_level_equipped: 291,
          items: { head: { item_id: 1, item_level: 308, name: 'Helm' } },
        },
      };
    case 'talents':
      return {
        talentLoadout: {
          loadout_spec_id: 65,
          loadout_text: 'CODE',
          active_hero_tree: { id: 49, traitTreeId: 790, name: 'Lightsmith', slug: 'lightsmith' },
        },
      };
    case 'guild':
      return { guild: { name: 'veow', realm: 'Demon Soul' } };
    case 'raid_progression':
      return {
        raid_progression: {
          [args[0] === 'current-expansion' ? 'tier-mn-1' : args[0]!]: { total_bosses: 9 },
        },
      };
    case 'raid_achievement_curve':
      return {
        raid_achievement_curve: args.map((raid) => ({ raid, aotc: '2026-04-22T01:53:00.000Z' })),
      };
    case 'mythic_plus_scores_by_season':
      return {
        mythic_plus_scores_by_season: [
          {
            season,
            scores: { all: 1760.9 },
            segments: { all: { score: 1760.9, color: '#72ff56' } },
          },
          ...(args[1] === 'previous'
            ? [{ season: 'season-mn-1', scores: { all: 3004.5 }, segments: {} }]
            : []),
        ],
      };
    case 'mythic_plus_recent_runs':
      return { mythic_plus_recent_runs: [RUN] };
    case 'mythic_plus_ranks':
      return { mythic_plus_ranks: { overall: { world: 1 } } };
    case 'mythic_plus_best_runs':
      return { mythic_plus_best_runs: [RUN] };
    default:
      return {};
  }
}

const BLIZZARD_RAIDS = '/blizzard/us/profile/wow/character/demon-soul/manongauz/encounters/raids';

/** Blizzard's raid encounters: one boss of the catalogue raid killed on Mythic. */
const ENCOUNTERS = {
  expansions: [
    {
      expansion: { id: 516, name: 'Midnight' },
      instances: [
        {
          instance: { id: 1, name: 'The Voidspire' },
          modes: [
            {
              difficulty: { type: 'MYTHIC', name: 'Mythic' },
              progress: {
                completed_count: 1,
                total_count: 6,
                encounters: [
                  {
                    encounter: { id: 2700, name: 'Imperator Averzian' },
                    completed_count: 6,
                    last_kill_timestamp: Date.parse('2026-05-11T18:25:00Z'),
                  },
                ],
              },
            },
          ],
        },
      ],
    },
  ],
};

const BLIZZARD_EQUIPMENT = '/blizzard/us/profile/wow/character/demon-soul/manongauz/equipment';
/** Raider.io's gear: a plain helm, and bracers with an embellishment. */
const GEAR = {
  item_level_equipped: 291,
  item_level_total: 291,
  items: {
    head: { item_id: 1, item_level: 291, name: 'Helm', bonuses: [13621] },
    wrist: { item_id: 2, item_level: 291, name: 'Bracers', bonuses: [13621, 8960] },
  },
};
/** The same bracers as Blizzard has them, which names the effect. */
const EQUIPMENT = {
  equipped_items: [
    { item: { id: 1 }, slot: { type: 'HEAD', name: 'Head' }, bonus_list: [13621] },
    {
      item: { id: 2 },
      slot: { type: 'WRIST', name: 'Wrist' },
      bonus_list: [13621, 8960],
      spells: [{ spell: { id: 1283697, name: 'Darkmoon Sigil' } }],
    },
  ],
};

const raiderIo = () => app.upstream.requestsTo('/raiderio');
const blizzard = () => app.upstream.requestsTo('/blizzard');
const fieldsOf = (request: RecordedRequest | undefined) =>
  request?.query.get('fields')?.split(',').sort();
const syncs = () => app.upstream.requestsTo('/rankwarden/mplus/characters/sync');

async function lookup(query = ''): Promise<{ status: number; body: Json; headers: Headers }> {
  const response = await fetch(
    `${app.url}/pve/character?region=us&realmSlug=demon-soul&characterName=Manongauz${query}`,
    { headers: { authorization: `Bearer ${token}` } },
  );

  return {
    status: response.status,
    body: (await response.json()) as Json,
    headers: response.headers,
  };
}

async function syncPosted(): Promise<RecordedRequest[]> {
  for (let i = 0; i < 100 && syncs().length === 0; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }

  return syncs();
}

beforeAll(async () => {
  app = await bootTestApp({
    env: {
      RATE_LIMIT_API_PER_MINUTE: '1000',
      RAIDERIO_MINUTE_LIMIT: '20',
      RAIDERIO_UTILISATION: '1',
      RAIDERIO_RETRY_LIMIT: '0',
      PVE_CATALOGUE_TTL_SECONDS: '1',
    },
  });
  ({ db, drop } = await openTestDatabase(app.dbName));

  await db.collection('raids').insertOne({
    id: 1,
    slug: 'tier-mn-1',
    name: 'Tier MN 1',
    expansionId: 11,
    starts: { us: new Date('2026-03-17T15:00:00Z') },
    encounters: [
      { id: 3176, slug: 'imperator-averzian', name: 'Imperator Averzian' },
      { id: 3177, slug: 'vorasius', name: 'Vorasius' },
    ],
  });
  // Read once and held for a minute by `CurrentSeasons`: set before any lookup.
  await db.collection('mplus_season_state').insertMany([
    { region: 'us', season: 'season-mn-2', ended: false },
    // Alts may be in another region of the same account.
    { region: 'eu', season: 'season-mn-2', ended: false },
  ]);
  // The PvP side, for `hasPvPData`: read once and held for a minute.
  await db.collection('season_state').insertOne({ region: 'us', seasonId: 42 });
  await db.collection('characters').createIndex({ searchName: 1 }, { name: 'character_search' });
  // Rankwarden's, as on its side: partial, so only linked characters are in it.
  await db
    .collection('mplus_characters')
    .createIndex(
      { accountId: 1 },
      { name: 'mplus_character_account', partialFilterExpression: { accountId: { $gt: '' } } },
    );
  await db.collection('mplus_seasons').insertOne({
    slug: 'season-mn-2',
    name: 'MN Season 2',
    expansionId: 11,
    starts: { us: new Date('2026-08-18T15:00:00Z') },
    dungeonIds: [9527],
    cutoffs: {
      us: {
        quantiles: { p999: { all: { minScore: 3900 } }, p990: { all: { minScore: 1700 } } },
      },
    },
  });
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
    if (request.path === '/rankwarden/mplus/characters/sync') return { status: 200, body: {} };
    if (request.path === BLIZZARD_RAIDS) return { status: 200, body: ENCOUNTERS };
    if (request.path.startsWith('/blizzard')) return { status: 404, body: {} };
    if (request.path !== '/raiderio/characters/profile') return undefined;
    // Raider.io answers 400 for a character it does not know.
    if (request.query.get('name') !== 'manongauz')
      return { status: 400, body: { message: 'not found' } };

    const fields = request.query.get('fields')?.split(',') ?? [];
    return { status: 200, body: Object.assign({ ...BASE }, ...fields.map(answerFor)) };
  });
  token = (await anonymousTokens(app)).access_token;
});

describe('GET /pve/character', () => {
  describe('embellishments', () => {
    const wears = (equipment: { status: number; body: unknown }, items: object = GEAR.items) =>
      app.upstream.route((request) => {
        if (request.path === BLIZZARD_EQUIPMENT) return equipment;
        if (request.path === '/rankwarden/mplus/characters/sync') return { status: 200, body: {} };
        if (request.path.startsWith('/blizzard')) return { status: 404, body: {} };
        if (request.path !== '/raiderio/characters/profile') return undefined;
        const fields = request.query.get('fields')?.split(',') ?? [];
        return {
          status: 200,
          body: Object.assign({ ...BASE }, ...fields.map(answerFor), {
            gear: { ...GEAR, items },
          }),
        };
      });
    const equipmentAsked = () => app.upstream.requestsTo(BLIZZARD_EQUIPMENT).length;

    beforeEach(() => app.upstream.reset());

    it('names each from Blizzard, once per page load', async () => {
      wears({ status: 200, body: EQUIPMENT });

      const { head, wrist } = (await lookup()).body.gear.items;
      expect(head.embellishment).toBeNull();
      expect(wrist.embellishment).toEqual({ spellId: 1283697, name: 'Darkmoon Sigil' });

      await lookup();
      expect(equipmentAsked()).toBe(1);
    });

    it('asks Blizzard nothing for a character with none', async () => {
      wears({ status: 200, body: EQUIPMENT }, { head: GEAR.items.head });

      expect((await lookup()).body.gear.items.head.embellishment).toBeNull();
      expect(equipmentAsked()).toBe(0);
    });

    it('still marks the piece, unnamed, when Blizzard cannot say', async () => {
      wears({ status: 404, body: {} });

      const { status, body } = await lookup();
      expect(status).toBe(200);
      expect(body.gear.items.wrist.embellishment).toEqual({ spellId: null, name: null });
    });
  });

  it('builds the whole page in one Raider.io request, then serves it from the cache', async () => {
    const first = await lookup();

    expect(first.status).toBe(200);
    expect(fieldsOf(raiderIo()[0])).toEqual([
      'gear',
      'guild',
      'mythic_plus_best_runs:all',
      'mythic_plus_highest_level_runs',
      'mythic_plus_previous_weekly_highest_level_runs',
      'mythic_plus_ranks',
      'mythic_plus_recent_runs',
      'mythic_plus_scores_by_season:current:previous',
      'mythic_plus_weekly_highest_level_runs',
      // The current expansion's raids, from the catalogue.
      'raid_achievement_curve:tier-mn-1',
      'raid_progression:current-expansion',
      'talents:categorized',
    ]);
    expect(first.body).toMatchObject({
      character: { name: 'Manongauz', activeSpecName: 'Holy', realm: 'Demon Soul' },
      guild: { name: 'veow', realm: 'Demon Soul' },
      gear: { itemLevelEquipped: 291 },
      raidProgression: { 'tier-mn-1': { total_bosses: 9 } },
      raidAchievementCurve: [{ raid: 'tier-mn-1' }],
      raidBosses: {
        'tier-mn-1': [
          {
            slug: 'imperator-averzian',
            kills: { mythic: { count: 6, lastKillAt: '2026-05-11T18:25:00.000Z' } },
          },
          { slug: 'vorasius', kills: {} },
        ],
      },
      mythicPlusScores: [
        {
          season: 'season-mn-2',
          scores: { all: 1760.9 },
          colors: { all: '#72ff56' },
          topPercent: { percent: 1, minScore: 1700 },
        },
        { season: 'season-mn-1', scores: { all: 3004.5 }, topPercent: null },
      ],
      mythicPlusBestRuns: [
        { dungeon: 'Temple of Sethraliss', spec: { id: 65 }, par_time_ms: 1920999 },
      ],
      mythicPlusRecentRuns: [{ dungeon: 'Temple of Sethraliss' }],
      stale: false,
    });
    expect(first.body.mythicPlusBestRuns[0]).not.toHaveProperty('keystone_run_id');
    // One Blizzard request for every boss, in English to match the catalogue's names.
    expect(blizzard()).toHaveLength(1);
    expect(blizzard()[0]?.query.get('locale')).toBe('en_US');

    const second = await lookup();
    expect(second.body).toEqual(first.body);
    expect(raiderIo()).toHaveLength(1);
    expect(blizzard()).toHaveLength(1);
  });

  it("gives Blizzard's class, spec, race and hero talent ids beside Raider.io's names", async () => {
    const page = await lookup();

    expect(page.body.character).toMatchObject({
      class: 'Paladin',
      classId: 2,
      activeSpecName: 'Holy',
      activeSpecId: 65,
      race: 'Human',
      raceId: 1,
    });
    expect(page.body).toMatchObject({ heroTalents: 'Lightsmith', heroTalentId: 49 });

    // A widget has no talents, so no hero tree, but the same base ids.
    const season = await lookup('&mplusSeasonScore=season-mn-2');
    expect(season.body.character).toMatchObject({ classId: 2, activeSpecId: 65, raceId: 1 });
    expect(season.body).not.toHaveProperty('heroTalentId');
  });

  it('still answers when Blizzard fails, with no bosses', async () => {
    app.upstream.route((request) =>
      request.path === BLIZZARD_RAIDS ? { status: 500, body: {} } : undefined,
    );

    const response = await lookup();

    expect(response.status).toBe(200);
    expect(response.body.raidBosses).toBeNull();
    expect(response.body.mythicPlusScores).toHaveLength(2);
  });

  it('pushes the season’s runs to Rankwarden after a fresh whole page', async () => {
    await lookup();

    const [push] = await syncPosted();
    expect(push?.body).toMatchObject({
      season: 'season-mn-2',
      region: 'us',
      realmSlug: 'demon-soul',
      characterName: 'Manongauz',
      dungeonRuns: [
        {
          dungeon: { id: 9527, slug: 'temple-of-sethraliss', shortName: 'TOS' },
          keystoneRunId: 14738020,
          specId: 65,
          role: 'healer',
        },
      ],
      profile: { className: 'Paladin', role: 'healer' },
    });
  });

  describe('previousMythicScore', () => {
    const stored = (season: string, mythicScore: number) => ({
      season,
      key: 'us/demon-soul/manongauz',
      region: 'us',
      realmSlug: 'demon-soul',
      characterName: 'Manongauz',
      mythicScore,
    });

    beforeEach(async () => {
      await db.collection('mplus_characters').deleteMany({});
    });

    it('is the score Rankwarden held before the page, beside Raider.io’s', async () => {
      await db.collection('mplus_characters').insertOne(stored('season-mn-2', 1700.4));

      const { body } = await lookup();

      expect(body.previousMythicScore).toBe(1700.4);
      expect(body.mythicPlusScores[0]).toMatchObject({
        season: 'season-mn-2',
        scores: { all: 1760.9 },
      });

      // Kept with the cached page, not read again.
      await db
        .collection('mplus_characters')
        .updateOne({ key: 'us/demon-soul/manongauz' }, { $set: { mythicScore: 1760.9 } });
      expect((await lookup()).body.previousMythicScore).toBe(1700.4);
    });

    it('is null when Rankwarden has not stored the character', async () => {
      expect((await lookup()).body.previousMythicScore).toBeNull();
    });

    it('is null when Raider.io already calls another season current', async () => {
      await db.collection('mplus_characters').insertOne(stored('season-mn-2', 1700.4));
      // A rollover Rankwarden has not seen yet: Raider.io is on the next season.
      app.upstream.route((request) => {
        if (request.path !== '/raiderio/characters/profile') return undefined;
        const fields = request.query.get('fields')?.split(',') ?? [];
        const body = Object.assign({ ...BASE }, ...fields.map(answerFor));
        body.mythic_plus_scores_by_season = [
          { season: 'season-mn-3', scores: { all: 120 }, segments: {} },
        ];
        return { status: 200, body };
      });

      expect((await lookup()).body.previousMythicScore).toBeNull();
    });

    it('is not on a widget answer', async () => {
      await db.collection('mplus_characters').insertOne(stored('season-mn-2', 1700.4));

      expect((await lookup('&mplusSeasonScore=season-mn-2')).body).not.toHaveProperty(
        'previousMythicScore',
      );
    });
  });

  describe('hasPvPData', () => {
    const pvp = (realmSlug: string, seasonId = 42) => ({
      seasonId,
      region: 'us',
      characterId: 1,
      characterName: 'Manongauz',
      searchName: searchNameOf('Manongauz'),
      realmSlug,
    });

    beforeEach(async () => {
      await db.collection('characters').deleteMany({});
    });

    it('is true only while the character is on its region’s current PvP ladders', async () => {
      expect((await lookup()).body.hasPvPData).toBe(false);

      // Another season, another realm of the same name: still no.
      await db.collection('characters').insertMany([pvp('demon-soul', 41), pvp('illidan')]);
      expect((await lookup()).body.hasPvPData).toBe(false);

      await db.collection('characters').insertOne(pvp('demon-soul'));
      // Read on every answer, widgets too: the cached page sees it.
      expect((await lookup()).body.hasPvPData).toBe(true);
      expect((await lookup('&mplusSeasonScore=season-mn-2')).body.hasPvPData).toBe(true);
    });
  });

  describe('account and alts', () => {
    const ACCOUNT = 'q7Xk2mP9vR4sT1wY8zB3cD';
    const character = (
      region: string,
      characterName: string,
      mythicScore: number,
      extra: Record<string, unknown> = {},
    ) => ({
      season: 'season-mn-2',
      region,
      key: `${region}/demon-soul/${characterName.toLowerCase()}`,
      realmSlug: 'demon-soul',
      realmName: 'Demon Soul',
      characterName,
      faction: 'alliance',
      mythicScore,
      previousMythicScore: mythicScore - 10,
      dungeonsCovered: 8,
      isFullyCovered: true,
      accountId: ACCOUNT,
      dungeonRuns: [
        {
          dungeon: { id: 9527, name: 'Murder Row', slug: 'murder-row', shortName: 'MR' },
          keystoneRunId: 77,
          mythicLevel: 12,
          score: 300.5,
          clearTimeMs: 1_800_000,
          timeRemainingMs: 120_000,
          numChests: 1,
          completedAt: new Date('2026-12-12T20:00:00Z'),
          specId: 65,
          role: 'healer',
        },
      ],
      profile: { classId: 2, className: 'Paladin', specId: 65, specName: 'Holy', role: 'healer' },
      ...extra,
    });

    beforeEach(async () => {
      await db.collection('mplus_characters').deleteMany({});
      await db.collection('hidden_entries').deleteMany({});
    });

    it('names the account, and lists its characters on a current board, in full', async () => {
      await db.collection('mplus_characters').insertMany([
        character('us', 'Manongauz', 1700),
        character('us', 'Tankalt', 2100),
        character('eu', 'Euroalt', 2900, { faction: null, isFullyCovered: false }),
        // A past season, another account, a hidden player: none of them.
        character('us', 'Oldalt', 3000, { season: 'season-mn-1' }),
        character('us', 'Stranger', 3000, { accountId: 'zzzzzzzzzzzzzzzzzzzzzz' }),
        character('us', 'Hiddenalt', 3000),
      ]);
      await db
        .collection('hidden_entries')
        .insertOne({ kind: 'character', key: 'us/demon-soul/hiddenalt' });

      const { body } = await lookup();

      expect(body.accountId).toBe(ACCOUNT);
      // The page's own character first, then the highest score.
      expect(body.alts).toEqual([
        expect.objectContaining({ characterName: 'Manongauz', current: true, mythicScore: 1700 }),
        {
          region: 'eu',
          characterName: 'Euroalt',
          realmSlug: 'demon-soul',
          realmName: 'Demon Soul',
          current: false,
          faction: null,
          season: 'season-mn-2',
          mythicScore: 2900,
          previousMythicScore: 2890,
          dungeonsCovered: 8,
          isFullyCovered: false,
          profile: {
            classId: 2,
            className: 'Paladin',
            specId: 65,
            specName: 'Holy',
            role: 'healer',
          },
          dungeonRuns: [
            {
              dungeon: { id: 9527, name: 'Murder Row', slug: 'murder-row', shortName: 'MR' },
              keystoneRunId: 77,
              mythicLevel: 12,
              score: 300.5,
              clearTimeMs: 1_800_000,
              timeRemainingMs: 120_000,
              numChests: 1,
              completedAt: '2026-12-12T20:00:00.000Z',
              specId: 65,
              role: 'healer',
            },
          ],
        },
        expect.objectContaining({ region: 'us', characterName: 'Tankalt', current: false }),
      ]);

      // Read on every answer: a new link shows on the cached page.
      await db.collection('mplus_characters').insertOne(character('us', 'Newalt', 2500));
      const again = await lookup();
      expect(again.body.alts.map((a: Json) => a.characterName)).toEqual([
        'Manongauz',
        'Euroalt',
        'Newalt',
        'Tankalt',
      ]);
    });

    it('sends no alts for a character linked to no account, or not on the board', async () => {
      await db
        .collection('mplus_characters')
        .insertMany([
          character('us', 'Manongauz', 1700, { accountId: null }),
          character('us', 'Tankalt', 2100),
        ]);

      const linked = await lookup();
      expect(linked.body.accountId).toBeNull();
      expect(linked.body).not.toHaveProperty('alts');

      await db.collection('mplus_characters').deleteMany({});
      const absent = await lookup();
      expect(absent.body.accountId).toBeNull();
      expect(absent.body).not.toHaveProperty('alts');
    });

    it('is not on a widget answer', async () => {
      await db.collection('mplus_characters').insertOne(character('us', 'Manongauz', 1700));

      const { body } = await lookup('&mplusSeasonScore=season-mn-2');

      expect(body).not.toHaveProperty('accountId');
      expect(body).not.toHaveProperty('alts');
    });
  });

  it('asks only for a raid when a widget names one, and caches it apart', async () => {
    const raid = await lookup('&raidProgression=tier-mn-1');

    expect(fieldsOf(raiderIo()[0])).toEqual([
      'raid_achievement_curve:tier-mn-1',
      'raid_progression:tier-mn-1',
    ]);
    expect(Object.keys(raid.body).sort()).toEqual([
      'character',
      'fetchedAt',
      'hasPvPData',
      'raidAchievementCurve',
      'raidBosses',
      'raidProgression',
      'realmSlug',
      'region',
      'stale',
    ]);
    expect(raid.body.raidAchievementCurve).toEqual([
      { raid: 'tier-mn-1', aotc: '2026-04-22T01:53:00.000Z' },
    ]);
    expect(Object.keys(raid.body.raidBosses)).toEqual(['tier-mn-1']);
    // A part, not the page: nothing to push.
    expect(syncs()).toHaveLength(0);

    await lookup('&raidProgression=tier-mn-1');
    expect(raiderIo()).toHaveLength(1);
    // The bosses of every raid were cached by the first answer.
    expect(blizzard()).toHaveLength(1);
  });

  it('shares one Blizzard request for bosses between the page and its raid widgets', async () => {
    await lookup();
    await lookup('&raidProgression=tier-mn-1');

    expect(blizzard()).toHaveLength(1);
  });

  it('shows no bosses for a season alone', async () => {
    const season = await lookup('&mplusSeasonScore=season-mn-2');

    expect(season.body).not.toHaveProperty('raidBosses');
    expect(blizzard()).toHaveLength(0);
  });

  it('asks for a raid and a season in one Raider.io request', async () => {
    const both = await lookup('&raidProgression=tier-mn-1&mplusSeasonScore=season-mn-2');

    expect(raiderIo()).toHaveLength(1);
    expect(fieldsOf(raiderIo()[0])).toEqual([
      'mythic_plus_scores_by_season:season-mn-2',
      'raid_achievement_curve:tier-mn-1',
      'raid_progression:tier-mn-1',
    ]);
    expect(both.body).toMatchObject({
      raidProgression: { 'tier-mn-1': { total_bosses: 9 } },
      raidAchievementCurve: [{ raid: 'tier-mn-1' }],
      mythicPlusScores: [{ season: 'season-mn-2' }],
    });
  });

  it('fetches only the missing part when a raid and a season are asked together', async () => {
    await lookup('&mplusSeasonScore=season-mn-2');
    const both = await lookup('&raidProgression=tier-mn-1&mplusSeasonScore=season-mn-2');

    expect(raiderIo()).toHaveLength(2);
    expect(fieldsOf(raiderIo()[1])).toEqual([
      'raid_achievement_curve:tier-mn-1',
      'raid_progression:tier-mn-1',
    ]);
    expect(both.body).toMatchObject({
      raidProgression: { 'tier-mn-1': { total_bosses: 9 } },
      mythicPlusScores: [{ season: 'season-mn-2' }],
    });
    expect(both.body).not.toHaveProperty('gear');
  });

  it('refuses a raid or season the catalogue does not hold, without asking Raider.io', async () => {
    const response = await lookup('&raidProgression=no-such-raid&mplusSeasonScore=season-zz-9');

    expect(response.status).toBe(400);
    expect(response.body.issues.map((issue: Json) => issue.path)).toEqual([
      'raidProgression',
      'mplusSeasonScore',
    ]);
    expect(raiderIo()).toHaveLength(0);
  });

  it('answers 404 for a character Raider.io does not know, and caches nothing', async () => {
    const response = await fetch(
      `${app.url}/pve/character?region=us&realmSlug=demon-soul&characterName=Nobody`,
      { headers: { authorization: `Bearer ${token}` } },
    );

    expect(response.status).toBe(404);
    expect(
      await app.app.get(CacheService).get('pve:character:us:demon-soul:nobody:full'),
    ).toBeNull();
  });

  it('honours forceRefresh once per cooldown', async () => {
    await lookup();
    await lookup('&forceRefresh=true');
    await lookup('&forceRefresh=true');

    expect(raiderIo()).toHaveLength(2);
  });

  describe('with the Raider.io budget spent', () => {
    async function spendBudget(): Promise<void> {
      const budget = app.app.get(RaiderIoBudget);
      for (;;) {
        try {
          await budget.acquire();
        } catch {
          return;
        }
      }
    }

    it('serves the expired page, marked stale', async () => {
      await lookup();
      const cache = app.app.get(CacheService);
      const full = (await cache.get<Json>(FULL_KEY))!;
      await cache.set(FULL_KEY, { ...full, fetchedAt: '2026-01-01T00:00:00.000Z' });

      await spendBudget();
      app.upstream.requests.length = 0;
      const response = await lookup();

      expect(response.status).toBe(200);
      expect(response.body).toMatchObject({ stale: true, fetchedAt: '2026-01-01T00:00:00.000Z' });
      expect(raiderIo()).toHaveLength(0);
    });

    it('answers 503 with Retry-After when nothing is cached', async () => {
      await spendBudget();
      const response = await lookup('&mplusSeasonScore=season-mn-2');

      expect(response.status).toBe(503);
      expect(response.headers.get('retry-after')).toBe('60');
    });
  });
});
