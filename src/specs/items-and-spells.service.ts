import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { RunLogger } from '@denipetrov/spirit-link/logging';

import { FixedWindowCounter } from '../auth/fixed-window-counter.js';
import type { Locale } from '../blizzard/blizzard.constants.js';
import { GameDataApi, type GameRecordKind } from '../blizzard/game-data.api.js';
import { describeError } from '../common/utils/errors.js';
import { inPool } from '../common/utils/in-pool.js';
import type { Env } from '../config/env.schema.js';
import { CacheService } from '../redis/cache.service.js';
import { RedisService } from '../redis/redis.service.js';
import type { ItemsAndSpellsQuery } from './dto/items-and-spells-query.dto.js';
import { nameIn, type Names } from './playable-data.js';

/** What Redis holds per id: `names` null when Blizzard has no such record. */
interface StoredRecord {
  names: Names | null;
  iconUrl: string | null;
}

export interface GameRecord {
  id: number;
  /** In the language asked for, else English; null when Blizzard has no such id. */
  name: string | null;
  iconUrl: string | null;
}

export interface ItemsAndSpellsResponse {
  locale: Locale;
  /** In the order asked. */
  items: GameRecord[];
  spells: GameRecord[];
  /**
   * False when some ids could not be read now (Blizzard failed, or the hour's
   * lookups are used up): they are left out, to be asked again later.
   */
  complete: boolean;
}

const recordCacheKey = (kind: GameRecordKind, id: number) => `game:${kind}:${id}`;

/** Ids read from Blizzard at once, per request. */
const CONCURRENCY = 6;
/** An id Blizzard does not know: asked again the next day, as a patch may add it. */
const MISSING_TTL_SECONDS = 86_400;

/**
 * Items' and spells' names and icons by id, many in one request: what the front
 * end would otherwise ask Wowhead one by one.
 *
 * Each id is one Redis value with its name in every language, so a second
 * language costs nothing. An id not cached costs two Blizzard requests (the
 * record, its media), and at most `ITEMS_AND_SPELLS_LOOKUPS_PER_HOUR` ids are
 * read an hour, across every visitor. Blizzard serves no record for some
 * spells, the crafted embellishments' among them: those answer null.
 */
@Injectable()
export class ItemsAndSpellsService {
  private readonly logger = new RunLogger(ItemsAndSpellsService.name);
  private readonly ttlSeconds: number;
  private readonly lookups: FixedWindowCounter;
  /** Ids being read on this replica: one read each. */
  private readonly reads = new Map<string, Promise<StoredRecord | null>>();

  constructor(
    private readonly gameData: GameDataApi,
    private readonly cache: CacheService,
    redis: RedisService,
    config: ConfigService<Env, true>,
  ) {
    this.ttlSeconds = config.get('ITEMS_AND_SPELLS_TTL_SECONDS', { infer: true });
    this.lookups = new FixedWindowCounter(
      redis.client,
      redis.key('budget', 'items-and-spells', ''),
      config.get('ITEMS_AND_SPELLS_LOOKUPS_PER_HOUR', { infer: true }),
      3_600,
    );
  }

  async lookup(query: ItemsAndSpellsQuery): Promise<ItemsAndSpellsResponse> {
    const wanted = [
      ...query.items.map((id) => ({ kind: 'item' as const, id })),
      ...query.spells.map((id) => ({ kind: 'spell' as const, id })),
    ];
    const cached = await this.cache.getMany<StoredRecord>(
      wanted.map(({ kind, id }) => recordCacheKey(kind, id)),
    );
    const found = await inPool(
      wanted.map((ref, i) => ({ ...ref, stored: cached[i] ?? null })),
      CONCURRENCY,
      async ({ kind, id, stored }) => ({
        kind,
        id,
        record: stored ?? (await this.read(kind, id)),
      }),
    );
    const records = (kind: GameRecordKind): GameRecord[] =>
      found.flatMap((entry) =>
        entry.kind === kind && entry.record
          ? [
              {
                id: entry.id,
                name: nameIn(entry.record.names ?? undefined, query.locale) || null,
                iconUrl: entry.record.iconUrl,
              },
            ]
          : [],
      );

    return {
      locale: query.locale,
      items: records('item'),
      spells: records('spell'),
      complete: found.every((entry) => entry.record !== null),
    };
  }

  private read(kind: GameRecordKind, id: number): Promise<StoredRecord | null> {
    const key = recordCacheKey(kind, id);
    let read = this.reads.get(key);
    if (!read) {
      read = this.fetch(kind, id, key).finally(() => this.reads.delete(key));
      this.reads.set(key, read);
    }

    return read;
  }

  /** From Blizzard, stored for every replica; null when it could not be read now. */
  private async fetch(kind: GameRecordKind, id: number, key: string): Promise<StoredRecord | null> {
    try {
      // Without Redis the count throws and nothing is asked: it could not be kept either.
      if (!(await this.lookups.hit('all')).allowed) return null;

      const names = await this.gameData.recordNames(kind, id);
      const record: StoredRecord = {
        names,
        iconUrl: names ? await this.gameData.recordIcon(kind, id) : null,
      };
      await this.cache.set(key, record, names ? this.ttlSeconds : MISSING_TTL_SECONDS);

      return record;
    } catch (error) {
      this.logger.warn(`${kind} ${id} not read: ${describeError(error)}`);
      return null;
    }
  }
}
