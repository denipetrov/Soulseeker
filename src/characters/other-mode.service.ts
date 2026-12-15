import { Injectable } from '@nestjs/common';
import { RunLogger } from '@denipetrov/spirit-link/logging';
import { searchNameOf } from '@denipetrov/spirit-link/search';

import { isRegion } from '../blizzard/blizzard.constants.js';
import { describeError } from '../common/utils/errors.js';
import { Collections, Indexes } from '../database/collections.js';
import { MongoService } from '../database/mongo.service.js';
import { CurrentSeasons } from '../seasons/current-seasons.service.js';
import type { CharacterDocument } from './entities/character.entity.js';
import {
  mplusCharacterKey,
  type MplusCharacterDocument,
} from './entities/mplus-character.entity.js';

/** `region/realm/name`, folded as Rankwarden folds the identity of a player. */
const identityOf = (region: string, realmSlug: string, name: string) =>
  mplusCharacterKey(region, realmSlug.toLowerCase(), name);

/**
 * Whether a character has data in the other game mode, so the front end can
 * turn off the toggle to a page with nothing on it: a PvP page asks about
 * Mythic+, a PvE page about PvP. "Has data" is: Rankwarden stores the
 * character in its region's current season, not hidden. One indexed read,
 * on every answer.
 *
 * A failed read answers true: an enabled toggle to an empty page is better
 * than a page the front end cannot reach.
 */
@Injectable()
export class OtherModePresence {
  private readonly logger = new RunLogger(OtherModePresence.name);

  constructor(
    private readonly mongo: MongoService,
    private readonly seasons: CurrentSeasons,
  ) {}

  /** On the region's current Mythic+ board (`mplus_characters`, by `season` and `key`). */
  async hasMplus(region: string, realmSlug: string, characterName: string): Promise<boolean> {
    try {
      const season = (await this.seasons.mplusSeasons()).find(
        (state) => state.region === region,
      )?.season;
      if (!season) return false;

      const doc = await this.mongo
        .collection<MplusCharacterDocument>(Collections.MplusCharacters)
        .findOne(
          {
            season,
            key: mplusCharacterKey(region, realmSlug, characterName),
            hidden: { $ne: true },
          },
          { projection: { _id: 1 } },
        );

      return doc !== null;
    } catch (error) {
      this.logger.warn(
        `Mythic+ presence of ${region}/${realmSlug}/${characterName} not read: ${describeError(error)}`,
      );
      return true;
    }
  }

  /**
   * On a current PvP ladder (`characters` in the region's current season).
   * Raider.io names no Blizzard id, so it is found by folded name through
   * `character_search`, then matched on the exact realm and name.
   */
  async hasPvp(region: string, realmSlug: string, characterName: string): Promise<boolean> {
    // China has no Blizzard ladders.
    if (!isRegion(region)) return false;

    try {
      const seasonId = (await this.seasons.pvpSeasons()).find(
        (state) => state.region === region,
      )?.seasonId;
      if (seasonId === undefined) return false;

      const docs = await this.mongo
        .collection<CharacterDocument>(Collections.Characters)
        .find(
          {
            searchName: searchNameOf(characterName),
            region,
            seasonId,
            hidden: { $ne: true },
          },
          { projection: { _id: 0, realmSlug: 1, characterName: 1 }, hint: Indexes.CharacterSearch },
        )
        .toArray();

      const wanted = identityOf(region, realmSlug, characterName);
      return docs.some((doc) => identityOf(region, doc.realmSlug, doc.characterName) === wanted);
    } catch (error) {
      this.logger.warn(
        `PvP presence of ${region}/${realmSlug}/${characterName} not read: ${describeError(error)}`,
      );
      return true;
    }
  }
}
