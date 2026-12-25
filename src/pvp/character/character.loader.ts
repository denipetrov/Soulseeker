import { Injectable } from '@nestjs/common';

import { DEFAULT_LOCALE, type Locale, type Region } from '../../blizzard/blizzard.constants.js';
import { ProfileApi } from '../../blizzard/profile.api.js';
import { bracketOfHref } from '../../blizzard/schemas/pvp-summary.schema.js';
import { PvpSeasonsService } from '../seasons/pvp-seasons.service.js';
import type { PvpSeason } from '../seasons/pvp-season.types.js';
import { lastingPartOf, localizedPartOf, ratingsPartOf } from './character.mapper.js';
import type { LastingPart, LocalizedPart, RatingsPart } from './character.types.js';
import { pvpHistoryOf } from './pvp-history.js';

export interface CharacterRef {
  region: Region;
  realmSlug: string;
  characterName: string;
}

/** The parts a load must fetch; the others are fresh in the cache. */
export interface PartsNeeded {
  ratings: boolean;
  lasting: boolean;
  /** The language part, in this locale; null when it is fresh. */
  locale: Locale | null;
}

/** What a load fetched: null for each part it was not asked for. */
export interface LoadedParts {
  ratings: RatingsPart | null;
  lasting: LastingPart | null;
  localized: LocalizedPart | null;
}

/**
 * The Blizzard calls behind one PvP character page, by cached part:
 *
 * - ratings: pvp-summary, statistics, then one request per ladder played;
 * - lasting: media, achievements, achievement statistics;
 * - localized (per language): profile, specializations, equipment.
 *
 * When the language part is needed the profile goes first, alone: a character
 * Blizzard does not have then costs 1 request, not 8. Once it exists every
 * other call runs at once. Any failure but a 404 fails the load, so a page is
 * never cached with a hole a retry would have filled.
 */
@Injectable()
export class CharacterLoader {
  constructor(
    private readonly profiles: ProfileApi,
    private readonly seasons: PvpSeasonsService,
  ) {}

  /** The parts asked for, or null when Blizzard has no such character (profile 404). */
  async load(ref: CharacterRef, need: PartsNeeded): Promise<LoadedParts | null> {
    const startedAt = new Date();
    const { region, realmSlug, characterName } = ref;

    // Only asked when the language part is needed: otherwise that part is fresh
    // in the cache, and the character existed within the TTL.
    const profile = need.locale
      ? await this.profiles.getProfile(region, realmSlug, characterName, need.locale)
      : null;
    if (need.locale && !profile) return null;

    const [ratings, lasting, rest] = await Promise.all([
      need.ratings ? this.ratings(ref, startedAt) : null,
      need.lasting ? this.lasting(ref, startedAt) : null,
      need.locale
        ? Promise.all([
            this.profiles.getSpecializations(region, realmSlug, characterName, need.locale),
            this.profiles.getEquipment(region, realmSlug, characterName, need.locale),
          ])
        : null,
    ]);

    const localized =
      need.locale && profile && rest
        ? localizedPartOf(
            { profile, specializations: rest[0], equipment: rest[1] },
            need.locale,
            startedAt,
          )
        : null;

    return { ratings, lasting, localized };
  }

  /**
   * pvp-summary and statistics, then one request per ladder the summary lists:
   * 2 + ladders. In English: nothing here is translated.
   */
  private async ratings(
    { region, realmSlug, characterName }: CharacterRef,
    startedAt: Date,
  ): Promise<RatingsPart> {
    const at = [region, realmSlug, characterName, DEFAULT_LOCALE] as const;
    const [summary, statistics] = await Promise.all([
      this.profiles.getPvpSummary(...at),
      this.profiles.getStatistics(...at),
    ]);

    const ladders = (summary?.brackets ?? []).flatMap(({ href }) => {
      const bracket = bracketOfHref(href);
      return bracket ? [bracket] : [];
    });

    const brackets = await Promise.all(
      [...new Set(ladders)].map(async (bracket) => ({
        bracket,
        payload: await this.profiles.getPvpBracket(
          region,
          realmSlug,
          characterName,
          bracket,
          DEFAULT_LOCALE,
        ),
      })),
    );

    return ratingsPartOf(
      {
        summary,
        brackets: brackets.flatMap(({ bracket, payload }) =>
          payload ? [{ bracket, payload }] : [],
        ),
        statistics,
      },
      startedAt,
    );
  }

  /**
   * Render URLs, highest ratings and the PvP history: 3 requests. Read in
   * English, which the history's name patterns need.
   */
  private async lasting(
    { region, realmSlug, characterName }: CharacterRef,
    startedAt: Date,
  ): Promise<LastingPart> {
    const at = [region, realmSlug, characterName, DEFAULT_LOCALE] as const;
    const [media, achievements, achievementStatistics, seasons] = await Promise.all([
      this.profiles.getMedia(...at),
      this.profiles.getAchievements(...at),
      this.profiles.getAchievementStatistics(...at),
      this.seasonsOf(region),
    ]);

    return lastingPartOf(
      {
        media,
        achievementStatistics,
        pvpHistory: achievements ? pvpHistoryOf(achievements, seasons) : [],
      },
      startedAt,
    );
  }

  /** Every season Rankwarden knows in the region, with its titles' achievement ids. */
  private seasonsOf(region: Region): Promise<PvpSeason[]> {
    return this.seasons.regionSeasons(region);
  }
}
