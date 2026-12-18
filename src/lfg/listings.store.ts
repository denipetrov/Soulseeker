import { ConflictException, Injectable } from '@nestjs/common';

import { RedisService } from '../redis/redis.service.js';
import { BROWSE_SCAN, MAX_LISTING_MS } from './lfg.constants.js';
import type { StoredListing } from './lfg.types.js';

/**
 * Replaces a listing only if it is still what was read. Keeps its expiry, or
 * moves it to `ARGV[3]` (Unix ms) when given.
 */
const COMPARE_AND_SET_SCRIPT = `
local current = redis.call('GET', KEYS[1])
if not current then return -1 end
if current ~= ARGV[1] then return 0 end
if ARGV[3] then
  redis.call('SET', KEYS[1], ARGV[2], 'PXAT', ARGV[3])
else
  redis.call('SET', KEYS[1], ARGV[2], 'KEEPTTL')
end
return 1`;

const CAS_ATTEMPTS = 5;

/** An account's sets outlive its newest listing by a day, then go on their own. */
const ACCOUNT_SET_TTL_MS = MAX_LISTING_MS + 24 * 3_600_000;

/**
 * Listings in Redis, each a JSON value that expires when the listing ends:
 *
 * - `<prefix>lfg:listing:<id>`: the listing, `PEXPIREAT` its `expiresAt`;
 * - `<prefix>lfg:index`: every listing's id, scored by creation (newest
 *   browsed first); an id whose listing has expired is dropped when read;
 * - `<prefix>lfg:owner:<battleNetId>`: an account's listings, and
 *   `<prefix>lfg:requests:<battleNetId>` the listings it asked to join, each
 *   scored by the listing's end, so ended ones are trimmed by score.
 *
 * Changes are compare-and-set: two replicas approving at once never lose one
 * another's change.
 */
@Injectable()
export class ListingsStore {
  constructor(private readonly redis: RedisService) {}

  private listingKey(id: string) {
    return this.redis.key('lfg', 'listing', id);
  }

  private get indexKey() {
    return this.redis.key('lfg', 'index');
  }

  private ownerKey(battleNetId: number) {
    return this.redis.key('lfg', 'owner', battleNetId);
  }

  private requestsKey(battleNetId: number) {
    return this.redis.key('lfg', 'requests', battleNetId);
  }

  async create(listing: StoredListing): Promise<void> {
    const expiresAt = Date.parse(listing.expiresAt);
    const ownerKey = this.ownerKey(listing.owner.battleNetId);
    await this.redis.client
      .multi()
      .set(this.listingKey(listing.id), JSON.stringify(listing), {
        expiration: { type: 'PXAT', value: expiresAt },
      })
      .zAdd(this.indexKey, { score: Date.parse(listing.createdAt), value: listing.id })
      .zAdd(ownerKey, { score: expiresAt, value: listing.id })
      .pExpire(ownerKey, ACCOUNT_SET_TTL_MS)
      .exec();
  }

  async get(id: string): Promise<StoredListing | null> {
    return parse(await this.redis.client.get(this.listingKey(id)));
  }

  /** The listings of `ids` that are still there, in the same order. */
  async getMany(ids: readonly string[]): Promise<StoredListing[]> {
    if (ids.length === 0) return [];
    const values = await this.redis.client.mGet(ids.map((id) => this.listingKey(id)));
    return values.flatMap((value) => parse(value) ?? []);
  }

  /**
   * Applies `change` to the listing as it is now, retrying on a concurrent
   * change. `change` may throw to refuse (its error passes through) and must
   * not keep state between calls. Null when the listing is gone.
   */
  async update<T>(
    id: string,
    change: (listing: StoredListing) => { listing: StoredListing; result: T },
  ): Promise<{ listing: StoredListing; result: T } | null> {
    const key = this.listingKey(id);
    for (let attempt = 0; attempt < CAS_ATTEMPTS; attempt++) {
      const raw = await this.redis.client.get(key);
      const current = parse(raw);
      if (!current || raw === null) return null;

      const changed = change(current);
      const moved = changed.listing.expiresAt !== current.expiresAt;
      const outcome = Number(
        await this.redis.client.eval(COMPARE_AND_SET_SCRIPT, {
          keys: [key],
          arguments: [
            raw,
            JSON.stringify(changed.listing),
            ...(moved ? [String(Date.parse(changed.listing.expiresAt))] : []),
          ],
        }),
      );
      if (outcome === 1) {
        if (moved) await this.rescore(changed.listing);
        return changed;
      }
      if (outcome === -1) return null;
    }

    throw new ConflictException({ message: 'The listing is changing; try again' });
  }

  /**
   * A listing whose end moved: its owner's and every requester's set score it
   * by the new end, so it is neither trimmed early nor kept late. `XX`: a
   * player who withdrew is not added back.
   */
  private async rescore(listing: StoredListing): Promise<void> {
    const score = Date.parse(listing.expiresAt);
    const requesters = new Set(
      [...listing.pending, ...listing.approved, ...listing.rejected].map((r) => r.battleNetId),
    );
    const batch = this.redis.client
      .multi()
      .zAdd(
        this.ownerKey(listing.owner.battleNetId),
        { score, value: listing.id },
        { condition: 'XX' },
      );
    for (const battleNetId of requesters) {
      batch.zAdd(this.requestsKey(battleNetId), { score, value: listing.id }, { condition: 'XX' });
    }
    await batch.exec();
  }

  async delete(listing: StoredListing): Promise<void> {
    await this.redis.client
      .multi()
      .del(this.listingKey(listing.id))
      .zRem(this.indexKey, listing.id)
      .zRem(this.ownerKey(listing.owner.battleNetId), listing.id)
      .exec();
  }

  /**
   * The newest listings, at most `BROWSE_SCAN`. Ids of ended listings are
   * removed from the index on the way.
   */
  async newest(): Promise<StoredListing[]> {
    const ids = await this.redis.client.zRange(this.indexKey, 0, BROWSE_SCAN - 1, { REV: true });
    if (ids.length === 0) return [];

    const values = await this.redis.client.mGet(ids.map((id) => this.listingKey(id)));
    const gone = ids.filter((_, index) => values[index] === null);
    if (gone.length > 0) await this.redis.client.zRem(this.indexKey, gone);

    return values.flatMap((value) => parse(value) ?? []);
  }

  /** The ids of an account's live listings, newest ending last. */
  ownerListingIds(battleNetId: number): Promise<string[]> {
    return this.liveIds(this.ownerKey(battleNetId));
  }

  /** The ids of the live listings an account asked to join. */
  requestedListingIds(battleNetId: number): Promise<string[]> {
    return this.liveIds(this.requestsKey(battleNetId));
  }

  async addRequestRef(battleNetId: number, listing: StoredListing): Promise<void> {
    const key = this.requestsKey(battleNetId);
    await this.redis.client
      .multi()
      .zAdd(key, { score: Date.parse(listing.expiresAt), value: listing.id })
      .pExpire(key, ACCOUNT_SET_TTL_MS)
      .exec();
  }

  async removeRequestRef(battleNetId: number, listingId: string): Promise<void> {
    await this.redis.client.zRem(this.requestsKey(battleNetId), listingId);
  }

  private async liveIds(key: string): Promise<string[]> {
    const now = Date.now();
    const [, ids] = (await this.redis.client
      .multi()
      .zRemRangeByScore(key, '-inf', now)
      .zRange(key, 0, -1)
      .exec()) as unknown as [number, string[]];
    return ids;
  }
}

function parse(value: string | null | undefined | object): StoredListing | null {
  return typeof value === 'string' ? (JSON.parse(value) as StoredListing) : null;
}
