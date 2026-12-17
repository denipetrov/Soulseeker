import { describe, expect, it } from 'vitest';

import { browseQuerySchema, createListingSchema, joinRequestSchema } from './listing-body.dto.js';

const inHours = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();
const character = { region: 'EU', realmSlug: 'tarren-mill', characterName: 'Healz' };
const base = { character, message: 'Hello', slots: [{ start: inHours(1), end: inHours(3) }] };

const issues = (result: { success: boolean; error?: { issues: { path: PropertyKey[] }[] } }) =>
  result.error?.issues.map((issue) => issue.path.join('.')) ?? [];

describe('createListingSchema', () => {
  it('fills defaults and normalises', () => {
    const parsed = createListingSchema.parse({
      ...base,
      type: 'pvp',
      bracket: 'RBG',
      roles: ['dps', 'DPS', 'healer'],
      specs: [
        { class: 'Priest', spec: 'Discipline' },
        { class: 'priest', spec: 'discipline' },
      ],
    });

    expect(parsed).toMatchObject({
      character: { region: 'eu' },
      bracket: 'rbg',
      roles: ['dps', 'healer'],
      specs: [{ class: 'priest', spec: 'discipline' }],
      language: null,
      faction: null,
      discordUrl: null,
      minRating: null,
    });
  });

  it('refuses unknown types, brackets and class/spec pairs', () => {
    expect(createListingSchema.safeParse({ ...base, type: 'arena' }).success).toBe(false);
    expect(
      createListingSchema.safeParse({ ...base, type: 'pvp', bracket: 'shuffle' }).success,
    ).toBe(false);
    expect(
      issues(
        createListingSchema.safeParse({
          ...base,
          type: 'pvp',
          bracket: '3v3',
          specs: [{ class: 'deathknight', spec: 'discipline' }],
        }),
      ),
    ).toEqual(['specs.0.spec']);
  });

  it('checks the availability windows', () => {
    const pvp = (slots: unknown) =>
      issues(createListingSchema.safeParse({ ...base, type: 'pvp', bracket: '2v2', slots }));

    expect(pvp([])).toEqual(['slots']);
    expect(pvp([{ start: inHours(3), end: inHours(1) }])).toEqual(['slots.0']);
    expect(pvp([{ start: inHours(1), end: inHours(26) }])).toEqual(['slots.0']);
    expect(pvp([{ start: inHours(-5), end: inHours(-1) }])).toEqual(['slots.0']);
    expect(pvp([{ start: inHours(24 * 30), end: inHours(24 * 30 + 2) }])).toEqual(['slots.0']);
    expect(pvp([{ start: '2026-12-18 18:00', end: inHours(2) }])).toEqual(['slots.0.start']);
  });

  it('caps a mythic raid group at 20', () => {
    const raid = (difficulty: string, groupSize: number) =>
      createListingSchema.safeParse({ ...base, type: 'raid', raid: 'x', difficulty, groupSize })
        .success;

    expect(raid('heroic', 30)).toBe(true);
    expect(raid('mythic', 21)).toBe(false);
    expect(raid('mythic', 20)).toBe(true);
  });

  it('checks a guild post’s hours, time zone and end', () => {
    const guild = {
      type: 'guild',
      character,
      message: 'Recruiting',
      guildName: "Kel'Thuzad Fans",
      guildRealmSlug: 'tarren-mill',
      days: ['sunday', 'monday'],
      hours: { start: '22:00', end: '01:00' },
      timeZone: 'Europe/Berlin',
      endsAt: inHours(24),
    };

    expect(createListingSchema.parse(guild)).toMatchObject({ days: ['monday', 'sunday'] });
    expect(
      issues(createListingSchema.safeParse({ ...guild, hours: { start: '25:00', end: '01:00' } })),
    ).toEqual(['hours.start']);
    expect(issues(createListingSchema.safeParse({ ...guild, timeZone: 'CEST+2' }))).toEqual([
      'timeZone',
    ]);
    expect(issues(createListingSchema.safeParse({ ...guild, endsAt: inHours(24 * 31) }))).toEqual([
      'endsAt',
    ]);
    expect(issues(createListingSchema.safeParse({ ...guild, guildName: '<b>x</b>' }))).toEqual([
      'guildName',
    ]);
  });
});

describe('joinRequestSchema', () => {
  it('makes an empty note null', () => {
    expect(joinRequestSchema.parse({ character, note: '  ' }).note).toBeNull();
    expect(joinRequestSchema.parse({ character }).note).toBeNull();
  });
});

describe('browseQuerySchema', () => {
  it('keeps type filters to their type, and a spec to its class', () => {
    expect(
      browseQuerySchema.safeParse({ type: 'raid', raid: 'x', difficulty: 'mythic' }).success,
    ).toBe(true);
    expect(browseQuerySchema.safeParse({ type: 'pvp', raid: 'x' }).success).toBe(false);
    expect(browseQuerySchema.safeParse({ class: 'mage', spec: 'frost' }).success).toBe(true);
    expect(browseQuerySchema.safeParse({ class: 'mage', spec: 'holy' }).success).toBe(false);
    expect(browseQuerySchema.parse({})).toMatchObject({ page: 1, pageSize: 20 });
  });
});
