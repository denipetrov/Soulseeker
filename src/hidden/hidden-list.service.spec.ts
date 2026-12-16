import type { ConfigService } from '@nestjs/config';
import { describe, expect, it } from 'vitest';

import type { Env } from '../config/env.schema.js';
import type { MongoService } from '../database/mongo.service.js';
import type { CacheService } from '../redis/cache.service.js';
import { HiddenList } from './hidden-list.service.js';

/** A cache whose reads stay pending until released, counting them. */
function pendingCache() {
  const reads: { key: string; release: (value: unknown) => void }[] = [];
  const cache = {
    getOrLoad: (key: string) =>
      new Promise((resolve) => {
        reads.push({ key, release: resolve });
      }),
    delete: async () => undefined,
    deleteByPrefix: async () => 0,
  } as unknown as CacheService;

  return { cache, reads };
}

const config = { get: () => 60 } as unknown as ConfigService<Env, true>;
const mongo = {} as MongoService;
const flush = () => new Promise((resolve) => setImmediate(resolve));

describe('HiddenList', () => {
  it('shares one read among callers asking while it is in flight', async () => {
    const { cache, reads } = pendingCache();
    const hidden = new HiddenList(mongo, cache, config);

    const asked = [hidden.current(), hidden.current(), hidden.current()];
    await flush();
    expect(reads).toHaveLength(1);

    reads[0]!.release({ characters: ['eu/kazzak/someone'], guilds: [7] });
    const sets = await Promise.all(asked);
    expect(sets.map((set) => set.isGuildHidden(7))).toEqual([true, true, true]);

    // Finished reads are not kept: the next caller reads again.
    void hidden.current();
    await flush();
    expect(reads).toHaveLength(2);
  });

  it('stops sharing a read begun before invalidate', async () => {
    const { cache, reads } = pendingCache();
    const hidden = new HiddenList(mongo, cache, config);

    const before = hidden.current();
    await flush();
    await hidden.invalidate();
    const after = hidden.current();
    await flush();

    expect(reads).toHaveLength(2);
    reads[0]!.release({ characters: [], guilds: [] });
    reads[1]!.release({ characters: [], guilds: [9] });
    expect((await before).isGuildHidden(9)).toBe(false);
    expect((await after).isGuildHidden(9)).toBe(true);
  });
});
