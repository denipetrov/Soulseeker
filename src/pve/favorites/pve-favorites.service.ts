import { Injectable } from '@nestjs/common';
import type { Filter } from 'mongodb';

import { mplusAltOf } from '../../characters/account-alts.service.js';
import type { FavoriteCharacterKey } from '../../characters/dto/favorite-keys.js';
import { BOSS_DIFFICULTIES } from '../../characters/entities/boss.entity.js';
import type { GuildDocument } from '../../characters/entities/guild.entity.js';
import type { MplusCharacterDocument } from '../../characters/entities/mplus-character.entity.js';
import type { RaidRankedGuild } from '../../characters/entities/raid.entity.js';
import { Collections } from '../../database/collections.js';
import { MongoService } from '../../database/mongo.service.js';
import { GuildLogos } from '../../guild-logos/guild-logos.store.js';
import { HiddenList } from '../../hidden/hidden-list.service.js';
import { isRaiderIoRegion } from '../../raiderio/raiderio.constants.js';
import { CurrentSeasons } from '../../seasons/current-seasons.service.js';
import { PveCatalogue, type CatalogueRaid } from '../../seasons/pve-catalogue.service.js';
import { encountersOf } from '../raid/raid.service.js';
import type { PveFavoritesBody } from './dto/pve-favorites-body.dto.js';
import type {
  GuildFavorite,
  GuildRaidStanding,
  MplusFavorite,
  PveFavoritesResponse,
} from './pve-favorites.types.js';
import { isoOrNull } from '../../common/utils/time.js';

const CHARACTER_PROJECTION = {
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
  accountId: 1,
  rioCharacterId: 1,
  updatedAt: 1,
} as const;

const GUILD_PROJECTION = { _id: 0, id: 1, name: 1, region: 1, realm: 1, faction: 1, logo: 1 };

/** One guild board's rows for the asked guilds: `boards.<world|region>.<difficulty>`. */
type Boards = Partial<Record<string, Partial<Record<string, RaidRankedGuild[]>>>>;

/**
 * Favorite characters and guilds, from Rankwarden.
 *
 * - **Characters**, by region, realm and name as on `POST /pvp/favorites`: each
 *   on its region's current Mythic+ board, as an alt shows it (score, profile,
 *   best run per dungeon). One read of `mplus_characters` by `season` and `key`
 *   (`mplus_character_identity`).
 * - **Guilds**, by Raider.io id: the guild from `guilds` (`guild_identity`), and
 *   its standing on the current raid's boards — one aggregation of the raid
 *   document that keeps only the asked guilds' rows of the `world` boards and
 *   their regions' boards, so the boards themselves (~180 KB each) never leave
 *   the database. Boards keep the top hundred: a guild below is on none.
 *
 * Hidden players and guilds are not found. Read on every call, not cached.
 */
@Injectable()
export class PveFavoritesService {
  constructor(
    private readonly mongo: MongoService,
    private readonly seasons: CurrentSeasons,
    private readonly catalogue: PveCatalogue,
    private readonly hidden: HiddenList,
    private readonly logos: GuildLogos,
  ) {}

  async favorites(body: PveFavoritesBody): Promise<PveFavoritesResponse> {
    const [characters, { raid, guilds }] = await Promise.all([
      this.characters(body.characters),
      this.guilds(body.guilds),
    ]);

    return {
      raid: raid && {
        slug: raid.slug,
        name: raid.name,
        icon: raid.icon,
        encounters: raid.encounters,
      },
      characters: body.characters.flatMap((key) => characters.get(key.key) ?? []),
      guilds: body.guilds.flatMap((id) => guilds.get(id) ?? []),
      notFound: {
        characters: body.characters.filter((key) => !characters.has(key.key)).map((k) => k.key),
        guilds: body.guilds.filter((id) => !guilds.has(id)),
      },
    };
  }

  private async characters(wanted: FavoriteCharacterKey[]): Promise<Map<string, MplusFavorite>> {
    if (wanted.length === 0) return new Map();

    const seasonOf = new Map(
      (await this.seasons.mplusSeasons()).map((state) => [state.region as string, state.season]),
    );
    const keys = new Map<string, string[]>();
    for (const key of wanted) {
      const season = seasonOf.get(key.region);
      if (season) keys.set(season, [...(keys.get(season) ?? []), key.key]);
    }
    if (keys.size === 0) return new Map();

    const filter: Filter<MplusCharacterDocument> = {
      $or: [...keys].map(([season, inSeason]) => ({ season, key: { $in: inSeason } })),
      hidden: { $ne: true },
    };
    const [docs, hidden] = await Promise.all([
      this.mongo
        .collection<MplusCharacterDocument>(Collections.MplusCharacters)
        .find(filter, { projection: CHARACTER_PROJECTION })
        .toArray(),
      this.hidden.current(),
    ]);

    const found = new Map<string, MplusFavorite>();
    for (const doc of docs) {
      if (hidden.isCharacterHidden(doc.region, doc.realmSlug, doc.characterName)) continue;
      // The season asked for is the region's own: a key is on one board.
      if (seasonOf.get(doc.region) !== doc.season) continue;

      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      const { current, ...alt } = mplusAltOf(doc, false);
      found.set(doc.key, {
        key: doc.key,
        ...alt,
        accountId: doc.accountId ?? null,
        rioCharacterId: doc.rioCharacterId ?? null,
        updatedAt: isoOrNull(doc.updatedAt),
      });
    }

    return found;
  }

  private async guilds(
    ids: number[],
  ): Promise<{ raid: CatalogueRaid | null; guilds: Map<number, GuildFavorite> }> {
    const [raid, docs, hidden, logoUrl] = await Promise.all([
      this.catalogue.currentRaid(),
      ids.length > 0
        ? this.mongo
            .collection<GuildDocument>(Collections.Guilds)
            .find({ id: { $in: ids }, hidden: { $ne: true } }, { projection: GUILD_PROJECTION })
            .toArray()
        : Promise.resolve([]),
      this.hidden.current(),
      this.logos.urls(),
    ]);

    const shown = docs.filter((doc) => !hidden.isGuildHidden(doc.id));
    const boards = raid ? await this.boards(raid.slug, shown) : {};

    const guilds = new Map<number, GuildFavorite>();
    for (const doc of shown) {
      guilds.set(doc.id, {
        id: doc.id,
        name: doc.name,
        region: doc.region,
        realmSlug: doc.realm.slug,
        realmName: doc.realm.name,
        faction: doc.faction ? doc.faction.toLowerCase() : null,
        logo: logoUrl(doc.logo),
        progress: progressOf(doc, boards),
      });
    }

    return { raid, guilds };
  }

  /** The asked guilds' rows of the raid's `world` boards and their regions' boards. */
  private async boards(raidSlug: string, guilds: Pick<GuildDocument, 'id' | 'region'>[]) {
    if (guilds.length === 0) return {};

    const ids = guilds.map((guild) => guild.id);
    // Region names become field paths: only the known ones.
    const regions = [
      ...new Set(guilds.map((guild) => guild.region).filter((region) => isRaiderIoRegion(region))),
    ];
    const rowsOf = (board: string, difficulty: string) => ({
      $filter: {
        input: { $ifNull: [`$guilds.${board}.${difficulty}`, []] },
        cond: { $in: ['$$this.guildId', ids] },
      },
    });
    const boards = Object.fromEntries(
      ['world', ...regions].map((board) => [
        board,
        Object.fromEntries(
          BOSS_DIFFICULTIES.map((difficulty) => [difficulty, rowsOf(board, difficulty)]),
        ),
      ]),
    );

    const [doc] = await this.mongo
      .collection(Collections.Raids)
      .aggregate<{ boards: Boards }>([
        { $match: { slug: raidSlug } },
        { $limit: 1 },
        { $project: { _id: 0, boards } },
      ])
      .toArray();

    return doc?.boards ?? {};
  }
}

/**
 * The guild on each difficulty it is ranked at: the world rank from the
 * `world` board; the region rank, pulls and kills from its region's board,
 * which reaches further down for the region, else from `world`.
 */
function progressOf(guild: Pick<GuildDocument, 'id' | 'region'>, boards: Boards) {
  const rowOf = (board: string, difficulty: string) =>
    boards[board]?.[difficulty]?.find((row) => row.guildId === guild.id);

  return BOSS_DIFFICULTIES.flatMap((difficulty): GuildRaidStanding[] => {
    const world = rowOf('world', difficulty);
    const own = rowOf(guild.region, difficulty);
    const row = own ?? world;
    if (!row) return [];

    const encounters = encountersOf(row);
    return [
      {
        difficulty,
        bossesDefeated: encounters.encountersDefeated.length,
        worldRank: world?.rank ?? null,
        regionRank: own?.rank ?? world?.regionRank ?? null,
        ...encounters,
      },
    ];
  });
}
