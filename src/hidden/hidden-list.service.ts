import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { RunLogger } from '@denipetrov/spirit-link/logging';
import { searchNameOf } from '@denipetrov/spirit-link/search';

import { isRegion } from '../blizzard/blizzard.constants.js';
import type { CharacterDocument } from '../characters/entities/character.entity.js';
import type { Env } from '../config/env.schema.js';
import { Collections, Indexes } from '../database/collections.js';
import { MongoService } from '../database/mongo.service.js';
import { describeError } from '../common/utils/errors.js';
import { CacheService } from '../redis/cache.service.js';
import { hiddenCharacterKey, parseHiddenCharacterKey, type HiddenCharacter } from './hidden-key.js';

const LIST_KEY = 'hidden:list';
const PVP_IDS_KEY = 'hidden:pvp-ids';

/**
 * Cached answers that hidden players are left out of in the query itself, so
 * paging and totals stay exact: dropped when the list changes. Everything
 * else checks the list as it answers, so it needs no purge.
 */
const FILTERED_IN_QUERY = ['pvp:board:', 'pve:mplus-board:', 'search:'];

/** When the answers are purged a second time after a change: past any read begun before it. */
export const HIDDEN_REPURGE_MS = 10_000;

/** Rankwarden's `hidden_entries` document. */
interface HiddenEntryDocument {
  kind: 'character' | 'guild';
  key: string;
}

/** The list as cached: plain arrays, so it survives JSON. */
interface HiddenListValue {
  characters: string[];
  guilds: number[];
}

/** A Blizzard character, which stays its id across seasons. */
export interface HiddenPvpCharacter {
  region: string;
  characterId: number;
}

/** The hidden players and guilds, to ask about. */
export class HiddenSet {
  readonly characters: ReadonlySet<string>;
  readonly guilds: ReadonlySet<number>;

  constructor(value: HiddenListValue) {
    this.characters = new Set(value.characters);
    this.guilds = new Set(value.guilds);
  }

  get empty(): boolean {
    return this.characters.size === 0 && this.guilds.size === 0;
  }

  isCharacterHidden(
    region: string | null | undefined,
    realmSlug: string | null | undefined,
    name: string | null | undefined,
  ): boolean {
    return Boolean(
      region &&
      realmSlug &&
      name &&
      this.characters.has(hiddenCharacterKey(region, realmSlug, name)),
    );
  }

  isGuildHidden(id: number | null | undefined): boolean {
    return id !== null && id !== undefined && this.guilds.has(id);
  }

  /** The hidden players' keys, those of `regions` only when given. */
  characterKeys(regions?: readonly string[]): string[] {
    return [...this.characters].filter(
      (key) => !regions || regions.includes(key.slice(0, key.indexOf('/'))),
    );
  }
}

/**
 * The players and guilds hidden through Rankwarden's `POST /hidden`
 * (`hidden_entries`), for every reader to leave out.
 *
 * The list is the source of truth, not the `hidden` flags Rankwarden copies
 * onto `characters`, `mplus_characters` and `guilds`: the `*_ratings` rows and
 * both archives carry no flag, and the list names a player before any document
 * of theirs exists. It is a few entries, cached in Redis for
 * `HIDDEN_LIST_TTL_SECONDS` and dropped at once when changed through
 * `POST /admin/hidden`; a change made straight on Rankwarden shows within the TTL.
 */
@Injectable()
export class HiddenList {
  private readonly logger = new RunLogger(HiddenList.name);
  private readonly ttlSeconds: number;
  /** The list's read in flight, shared by whoever asks meanwhile. */
  private listRead: Promise<HiddenListValue> | null = null;
  /** The hidden players' PvP ids' read in flight, shared the same way. */
  private idsRead: Promise<HiddenPvpCharacter[]> | null = null;

  constructor(
    private readonly mongo: MongoService,
    private readonly cache: CacheService,
    config: ConfigService<Env, true>,
  ) {
    this.ttlSeconds = config.get('HIDDEN_LIST_TTL_SECONDS', { infer: true });
  }

  /**
   * The list, one Redis read for every caller waiting at the same moment: a
   * world board asks once per region, a search once per list. Only reads in
   * flight are shared, never a finished one, and `invalidate` stops sharing
   * them, so a change is seen from the next request as before.
   */
  async current(): Promise<HiddenSet> {
    if (!this.listRead) {
      const read: Promise<HiddenListValue> = this.readList().finally(() => {
        if (this.listRead === read) this.listRead = null;
      });
      this.listRead = read;
    }

    return new HiddenSet(await this.listRead);
  }

  private async readList(): Promise<HiddenListValue> {
    const value = await this.cache.getOrLoad<HiddenListValue>(
      LIST_KEY,
      async () => {
        const entries = await this.mongo
          .collection<HiddenEntryDocument>(Collections.HiddenEntries)
          .find({}, { projection: { _id: 0, kind: 1, key: 1 } })
          .toArray();

        return {
          characters: entries.filter((e) => e.kind === 'character').map((e) => e.key),
          guilds: entries.filter((e) => e.kind === 'guild').map((e) => Number(e.key)),
        };
      },
      this.ttlSeconds,
    );

    return value ?? { characters: [], guilds: [] };
  }

  /**
   * The Blizzard character ids of the hidden players, every season's: the
   * `*_ratings` rows and the archive name a character by id only. Found through
   * `character_search` by folded name, then matched on the exact key, as
   * Rankwarden matches them (folding drops accents: `Bìbà` is not `Biba`).
   */
  async pvpCharacterIds(): Promise<HiddenPvpCharacter[]> {
    // Shared as `current` is: `pvpExclusion` is asked once per region on world.
    if (!this.idsRead) {
      const read: Promise<HiddenPvpCharacter[]> = this.readPvpCharacterIds().finally(() => {
        if (this.idsRead === read) this.idsRead = null;
      });
      this.idsRead = read;
    }

    return this.idsRead;
  }

  private async readPvpCharacterIds(): Promise<HiddenPvpCharacter[]> {
    const hidden = await this.current();
    const players = hidden
      .characterKeys()
      .map(parseHiddenCharacterKey)
      .filter((player): player is HiddenCharacter => player !== null && isRegion(player.region));
    if (players.length === 0) return [];

    const ids = await this.cache.getOrLoad<HiddenPvpCharacter[]>(
      PVP_IDS_KEY,
      async () => {
        const docs = await this.mongo
          .collection<CharacterDocument>(Collections.Characters)
          .find(
            { searchName: { $in: [...new Set(players.map((p) => searchNameOf(p.name)))] } },
            {
              projection: { _id: 0, region: 1, characterId: 1, realmSlug: 1, characterName: 1 },
              hint: Indexes.CharacterSearch,
            },
          )
          .toArray();

        const unique = new Map<string, HiddenPvpCharacter>();
        for (const doc of docs) {
          if (
            !hidden.characters.has(hiddenCharacterKey(doc.region, doc.realmSlug, doc.characterName))
          )
            continue;
          unique.set(`${doc.region}:${doc.characterId}`, {
            region: doc.region,
            characterId: doc.characterId,
          });
        }

        return [...unique.values()];
      },
      this.ttlSeconds,
    );

    return ids ?? [];
  }

  /**
   * A MongoDB condition that leaves the hidden players' rows out of a PvP read
   * (`*_ratings`, `archive_entries`): `$nor` one `{ region, characterId $in }`
   * per region. Null when nobody in `regions` is hidden, so the query is untouched.
   */
  async pvpExclusion(regions: readonly string[]): Promise<Record<string, unknown> | null> {
    const byRegion = new Map<string, number[]>();
    for (const { region, characterId } of await this.pvpCharacterIds()) {
      if (!regions.includes(region)) continue;
      byRegion.set(region, [...(byRegion.get(region) ?? []), characterId]);
    }
    if (byRegion.size === 0) return null;

    return {
      $nor: [...byRegion].map(([region, ids]) => ({ region, characterId: { $in: ids } })),
    };
  }

  /**
   * Drops the cached list and every cached answer filtered by it in the query,
   * now and once more `HIDDEN_REPURGE_MS` later: a replica that read the old
   * list just before can still be writing the list, the ids or a board page
   * from it. The second purge drops those, so the change holds without waiting
   * out their TTL.
   */
  async invalidate(): Promise<void> {
    await this.purge();
    this.logger.log('Hidden list changed');

    const again = setTimeout(() => {
      void this.purge().catch((error: unknown) => {
        this.logger.warn(`Hidden list second purge failed: ${describeError(error)}`);
      });
    }, HIDDEN_REPURGE_MS);
    again.unref();
  }

  private async purge(): Promise<void> {
    // Reads begun before the change are not handed to anyone asking after it.
    this.listRead = null;
    this.idsRead = null;
    await this.cache.delete(LIST_KEY);
    await this.cache.delete(PVP_IDS_KEY);
    const purged = await this.cache.deleteByPrefix(FILTERED_IN_QUERY);
    this.logger.debug(`Hidden list purge: ${purged} cached answer(s) dropped`);
  }
}
