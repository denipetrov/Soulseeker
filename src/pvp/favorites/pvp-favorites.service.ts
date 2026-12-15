import { Injectable } from '@nestjs/common';
import { searchNameOf } from '@denipetrov/spirit-link/search';
import type { Filter } from 'mongodb';

import { pvpAltOf } from '../../characters/account-alts.service.js';
import type { FavoriteCharacterKey } from '../../characters/dto/favorite-keys.js';
import type { CharacterDocument } from '../../characters/entities/character.entity.js';
import { mplusCharacterKey } from '../../characters/entities/mplus-character.entity.js';
import { Collections, Indexes } from '../../database/collections.js';
import { MongoService } from '../../database/mongo.service.js';
import { HiddenList } from '../../hidden/hidden-list.service.js';
import { CurrentSeasons } from '../../seasons/current-seasons.service.js';
import type { PvpFavoritesBody } from './dto/pvp-favorites-body.dto.js';
import type { PvpFavorite, PvpFavoritesResponse } from './pvp-favorites.types.js';

const PROJECTION = {
  _id: 0,
  seasonId: 1,
  region: 1,
  characterId: 1,
  characterName: 1,
  realmSlug: 1,
  faction: 1,
  brackets: 1,
  accountId: 1,
  updatedAt: 1,
  'profile.class': 1,
  'profile.spec': 1,
  'profile.heroTalentTree': 1,
  'profile.race': 1,
  'profile.level': 1,
  'profile.gender': 1,
  'profile.realmName': 1,
  'profile.lastLoginAt': 1,
  'profile.guild': 1,
  'profile.title': 1,
  'profile.averageItemLevel': 1,
  'profile.equippedItemLevel': 1,
} as const;

/** The stored character as a key: realm slug and name folded as the request's. */
const keyOf = (doc: Pick<CharacterDocument, 'region' | 'realmSlug' | 'characterName'>) =>
  mplusCharacterKey(doc.region, doc.realmSlug.toLowerCase(), doc.characterName);

const iso = (value: Date | string | null | undefined) =>
  value ? new Date(value).toISOString() : null;

/**
 * A list of favorite characters, each with what Rankwarden stores of it in
 * its region's current season: the profile, and every ladder with rating,
 * rank and games. Asked for by region, realm and name, as on the PvE side.
 *
 * One read of `characters` for the whole list, through `character_search`
 * (by folded name, region and season), then matched on the exact realm and
 * name. Hidden players are not found. Read on every call, not cached: the
 * list is the caller's own and the read is small.
 */
@Injectable()
export class PvpFavoritesService {
  constructor(
    private readonly mongo: MongoService,
    private readonly seasons: CurrentSeasons,
    private readonly hidden: HiddenList,
  ) {}

  async favorites(body: PvpFavoritesBody): Promise<PvpFavoritesResponse> {
    const wanted = body.characters;
    if (wanted.length === 0) return { characters: [], notFound: [] };

    const found = await this.find(wanted);

    return {
      characters: wanted.flatMap((key) => found.get(key.key) ?? []),
      notFound: wanted.filter((key) => !found.has(key.key)).map((key) => key.key),
    };
  }

  private async find(wanted: FavoriteCharacterKey[]): Promise<Map<string, PvpFavorite>> {
    const seasonOf = new Map(
      (await this.seasons.pvpSeasons()).map((state) => [state.region as string, state.seasonId]),
    );

    const names = new Map<string, Set<string>>();
    for (const key of wanted) {
      if (!seasonOf.has(key.region)) continue;
      const set = names.get(key.region) ?? new Set();
      set.add(searchNameOf(key.characterName));
      names.set(key.region, set);
    }
    if (names.size === 0) return new Map();

    const filter: Filter<CharacterDocument> = {
      $or: [...names].map(([region, searchNames]) => ({
        region: region as CharacterDocument['region'],
        seasonId: seasonOf.get(region)!,
        searchName: { $in: [...searchNames] },
      })),
      hidden: { $ne: true },
    };
    const [docs, hidden] = await Promise.all([
      this.mongo
        .collection<CharacterDocument>(Collections.Characters)
        .find(filter, { projection: PROJECTION, hint: Indexes.CharacterSearch })
        .toArray(),
      this.hidden.current(),
    ]);

    const asked = new Set(wanted.map((key) => key.key));
    const found = new Map<string, PvpFavorite>();
    for (const doc of docs) {
      const key = keyOf(doc);
      if (!asked.has(key)) continue;
      if (hidden.isCharacterHidden(doc.region, doc.realmSlug, doc.characterName)) continue;

      // Two characters of one name and realm in a season (one deleted, one
      // made after): the one Rankwarden wrote last.
      const earlier = found.get(key);
      if (earlier && (earlier.updatedAt ?? '') >= (iso(doc.updatedAt) ?? '')) continue;

      found.set(key, favoriteOf(key, doc));
    }

    return found;
  }
}

function favoriteOf(key: string, doc: CharacterDocument): PvpFavorite {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { current, ...alt } = pvpAltOf(doc, false);
  const profile = doc.profile;

  return {
    key,
    seasonId: doc.seasonId,
    ...alt,
    accountId: doc.accountId ?? null,
    guild: profile?.guild ? { id: profile.guild.id, name: profile.guild.name } : null,
    title: profile?.title ?? null,
    averageItemLevel: profile?.averageItemLevel ?? null,
    equippedItemLevel: profile?.equippedItemLevel ?? null,
    updatedAt: iso(doc.updatedAt),
  };
}
