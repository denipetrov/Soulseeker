import { Injectable } from '@nestjs/common';
import type { Filter } from 'mongodb';

import { Collections, Indexes } from '../database/collections.js';
import { MongoService } from '../database/mongo.service.js';
import { HiddenList } from '../hidden/hidden-list.service.js';
import { classIdOf, specIdOf } from '../pvp/specs.js';
import { slugOf } from '../pvp/leaderboard/leaderboard.mapper.js';
import { CurrentSeasons } from '../seasons/current-seasons.service.js';
import type { CharacterDocument, ProfileStatus } from './entities/character.entity.js';
import {
  mplusCharacterKey,
  type DungeonRun,
  type MplusCharacterDocument,
} from './entities/mplus-character.entity.js';
import { isoOrNull } from '../common/utils/time.js';

/**
 * More characters than any account has in the current seasons: a cap on a
 * corrupt link, not a page size.
 */
const ALTS_LIMIT = 200;

/** The ladder families, in the order the front end shows them. */
const FAMILIES = ['2v2', '3v3', 'rbg', 'shuffle', 'blitz'] as const;
export type PvpFamily = (typeof FAMILIES)[number];

/** One ladder an alt stands on this season, as Rankwarden stores it. */
export interface PvpAltBracket {
  /** Ladder name: `3v3`, or `shuffle-mage-fire` on a spec ladder. */
  bracket: string;
  /** `2v2`, `3v3`, `rbg`, `shuffle` or `blitz`. */
  family: PvpFamily | null;
  /** The ladder's class and spec on Solo Shuffle and Blitz; null elsewhere. */
  class: string | null;
  spec: string | null;
  specId: number | null;
  rating: number;
  /** The rating before Rankwarden's latest write; null on a first appearance. */
  previousRating: number | null;
  rank: number | null;
  /** Matches; on Solo Shuffle and Blitz spec ladders, rounds. */
  played: number;
  won: number;
  lost: number;
  /** When Rankwarden last read the ladder. */
  fetchedAt: string | null;
}

/** A character of the same account, on a current PvP ladder. */
export interface PvpAlt {
  region: string;
  characterId: number;
  characterName: string;
  realmSlug: string;
  realmName: string | null;
  /** True for the character whose page this is. */
  current: boolean;
  /** Lowercase: `alliance` or `horde`. */
  faction: string | null;
  level: number | null;
  /** Lowercase: `male` or `female`. */
  gender: string | null;
  class: string | null;
  classId: number | null;
  /** The active spec. */
  spec: string | null;
  specId: number | null;
  /** The active spec's hero talent tree. */
  heroTalents: string | null;
  heroTalentId: number | null;
  race: string | null;
  raceId: number | null;
  /** When Blizzard last saw the character logged in. */
  lastLoginAt: string | null;
  /**
   * Whether Blizzard still has the character's profile, as Rankwarden last
   * found it: `ok`; `missing` (404: deleted, renamed, moved, or too long
   * without a login); `unparseable` (Blizzard answered something Rankwarden
   * cannot read). Null before Rankwarden first asked. Mark the other two.
   */
  profileStatus: ProfileStatus | null;
  /**
   * Every ladder the character is on this season, by family (2v2, 3v3, RBG,
   * Solo Shuffle, Blitz), highest rating first within one.
   */
  brackets: PvpAltBracket[];
}

/** A character of the same account, on a current Mythic+ board. */
export interface MplusAlt {
  region: string;
  characterName: string;
  realmSlug: string;
  realmName: string | null;
  /** True for the character whose page this is. */
  current: boolean;
  faction: string | null;
  /** Raider.io season slug of the board it is on. */
  season: string;
  mythicScore: number;
  /** The score before Rankwarden's latest write; null on a first write. */
  previousMythicScore: number | null;
  dungeonsCovered: number;
  isFullyCovered: boolean;
  profile: MplusCharacterDocument['profile'];
  /** Best run per dungeon, highest score first (`completedAt` as an ISO string). */
  dungeonRuns: (Omit<DungeonRun, 'completedAt'> & { completedAt: string })[];
}

type PvpAltDoc = Pick<
  CharacterDocument,
  | 'region'
  | 'characterId'
  | 'characterName'
  | 'realmSlug'
  | 'faction'
  | 'brackets'
  | 'profile'
  | 'profileStatus'
>;
type MplusAltDoc = Pick<
  MplusCharacterDocument,
  | 'region'
  | 'characterName'
  | 'realmSlug'
  | 'realmName'
  | 'faction'
  | 'season'
  | 'mythicScore'
  | 'previousMythicScore'
  | 'dungeonsCovered'
  | 'isFullyCovered'
  | 'profile'
  | 'dungeonRuns'
  | 'key'
>;

const lower = (value: string | null | undefined) => (value ? value.toLowerCase() : null);
/** `shuffle-mage-fire` → family `shuffle`, class `mage`, spec `fire`. */
export function ladderOf(bracket: string): Pick<PvpAltBracket, 'family' | 'class' | 'spec'> {
  const [family, cls, spec] = bracket.split('-');
  const known = (FAMILIES as readonly string[]).includes(family ?? '');

  return {
    family: known ? (family as PvpFamily) : null,
    class: cls ?? null,
    spec: spec ?? null,
  };
}

export function pvpAltOf(doc: PvpAltDoc, current: boolean): PvpAlt {
  const profile = doc.profile;
  const cls = slugOf(profile?.class?.name);
  const spec = slugOf(profile?.spec?.name);

  const brackets = Object.entries(doc.brackets ?? {})
    .filter(([, standing]) => standing.rating > 0)
    .map(([bracket, standing]): PvpAltBracket => {
      const ladder = ladderOf(bracket);
      return {
        bracket,
        ...ladder,
        specId: ladder.spec ? specIdOf(ladder.class, ladder.spec) : null,
        rating: standing.rating,
        previousRating: standing.previousRating ?? null,
        rank: standing.rank ?? null,
        played: standing.played ?? 0,
        won: standing.won ?? 0,
        lost: standing.lost ?? 0,
        fetchedAt: isoOrNull(standing.fetchedAt),
      };
    })
    .sort(
      (a, b) =>
        familyOrder(a.family) - familyOrder(b.family) ||
        b.rating - a.rating ||
        a.bracket.localeCompare(b.bracket),
    );

  return {
    region: doc.region,
    characterId: doc.characterId,
    characterName: doc.characterName,
    realmSlug: doc.realmSlug,
    realmName: profile?.realmName ?? null,
    current,
    faction: lower(doc.faction),
    level: profile?.level ?? null,
    gender: lower(profile?.gender),
    class: cls,
    classId: profile?.class?.id ?? classIdOf(cls),
    spec,
    specId: profile?.spec?.id ?? specIdOf(cls, spec),
    heroTalents: profile?.heroTalentTree?.name ?? null,
    heroTalentId: profile?.heroTalentTree?.id ?? null,
    race: profile?.race?.name ?? null,
    raceId: profile?.race?.id ?? null,
    lastLoginAt: isoOrNull(profile?.lastLoginAt),
    profileStatus: doc.profileStatus ?? null,
    brackets,
  };
}

const familyOrder = (family: PvpFamily | null) =>
  family === null ? FAMILIES.length : FAMILIES.indexOf(family);

export function mplusAltOf(doc: MplusAltDoc, current: boolean): MplusAlt {
  return {
    region: doc.region,
    characterName: doc.characterName,
    realmSlug: doc.realmSlug,
    realmName: doc.realmName ?? null,
    current,
    faction: lower(doc.faction),
    season: doc.season,
    mythicScore: doc.mythicScore,
    previousMythicScore: doc.previousMythicScore ?? null,
    dungeonsCovered: doc.dungeonsCovered ?? 0,
    isFullyCovered: doc.isFullyCovered ?? false,
    profile: doc.profile,
    dungeonRuns: (doc.dungeonRuns ?? []).map((run) => ({
      ...run,
      completedAt: new Date(run.completedAt).toISOString(),
    })),
  };
}

const bestRating = (alt: PvpAlt) => Math.max(0, ...alt.brackets.map((b) => b.rating));

/**
 * The characters of one player account (`accountId`, from Soulseeker's
 * Battle.net logins) in each region's current season, from the same
 * collection as the page, the page's own character included and flagged
 * `current`. Hidden players are left out. One read through the partial
 * `accountId` index.
 */
@Injectable()
export class AccountAlts {
  constructor(
    private readonly mongo: MongoService,
    private readonly seasons: CurrentSeasons,
    private readonly hidden: HiddenList,
  ) {}

  /** PvP: the page's character first, then best rating first. */
  async pvp(accountId: string, self: { region: string; characterId: number }): Promise<PvpAlt[]> {
    const seasons = await this.seasons.pvpSeasons();
    if (seasons.length === 0) return [];

    const filter: Filter<CharacterDocument> = {
      accountId,
      $or: seasons.map(({ region, seasonId }) => ({ region, seasonId })),
      hidden: { $ne: true },
    };
    const [docs, hidden] = await Promise.all([
      this.mongo
        .collection<CharacterDocument>(Collections.Characters)
        .find(filter, {
          projection: {
            _id: 0,
            region: 1,
            characterId: 1,
            characterName: 1,
            realmSlug: 1,
            faction: 1,
            brackets: 1,
            profileStatus: 1,
            'profile.class': 1,
            'profile.spec': 1,
            'profile.heroTalentTree': 1,
            'profile.race': 1,
            'profile.level': 1,
            'profile.gender': 1,
            'profile.realmName': 1,
            'profile.lastLoginAt': 1,
          },
        })
        .hint(Indexes.CharacterAccount)
        .limit(ALTS_LIMIT)
        .toArray(),
      this.hidden.current(),
    ]);

    return docs
      .filter((doc) => !hidden.isCharacterHidden(doc.region, doc.realmSlug, doc.characterName))
      .map((doc) =>
        pvpAltOf(
          doc as PvpAltDoc,
          doc.region === self.region && doc.characterId === self.characterId,
        ),
      )
      .sort(
        (a, b) =>
          Number(b.current) - Number(a.current) ||
          bestRating(b) - bestRating(a) ||
          a.characterName.localeCompare(b.characterName),
      );
  }

  /**
   * The account of a character on its region's current Mythic+ board, and the
   * account's characters there: the page's character first, then highest score
   * first. `accountId` null (and no alts) when the character is on no current
   * board or linked to no account.
   */
  async mplus(
    region: string,
    realmSlug: string,
    characterName: string,
  ): Promise<{ accountId: string | null; alts: MplusAlt[] | null }> {
    const seasons = await this.seasons.mplusSeasons();
    const season = seasons.find((state) => state.region === region)?.season;
    if (!season) return { accountId: null, alts: null };

    const key = mplusCharacterKey(region, realmSlug, characterName);
    const characters = this.mongo.collection<MplusCharacterDocument>(Collections.MplusCharacters);
    const own = await characters.findOne({ season, key }, { projection: { _id: 0, accountId: 1 } });
    const accountId = own?.accountId ?? null;
    if (!accountId) return { accountId: null, alts: null };

    const filter: Filter<MplusCharacterDocument> = {
      accountId,
      $or: seasons.map((state) => ({ region: state.region, season: state.season })),
      hidden: { $ne: true },
    };
    const [docs, hidden] = await Promise.all([
      characters
        .find(filter, {
          projection: {
            _id: 0,
            key: 1,
            region: 1,
            characterName: 1,
            realmSlug: 1,
            realmName: 1,
            faction: 1,
            season: 1,
            mythicScore: 1,
            previousMythicScore: 1,
            dungeonsCovered: 1,
            isFullyCovered: 1,
            profile: 1,
            dungeonRuns: 1,
          },
        })
        .hint(Indexes.MplusCharacterAccount)
        .limit(ALTS_LIMIT)
        .toArray(),
      this.hidden.current(),
    ]);

    const alts = docs
      .filter((doc) => !hidden.isCharacterHidden(doc.region, doc.realmSlug, doc.characterName))
      .map((doc) => mplusAltOf(doc as MplusAltDoc, doc.key === key))
      .sort(
        (a, b) =>
          Number(b.current) - Number(a.current) ||
          b.mythicScore - a.mythicScore ||
          a.characterName.localeCompare(b.characterName),
      );

    return { accountId, alts };
  }
}
