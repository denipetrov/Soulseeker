import { ConflictException, Injectable } from '@nestjs/common';
import type { Document, Filter } from 'mongodb';

import { Collections, LfgListingIndexes } from '../database/collections.js';
import { MongoService } from '../database/mongo.service.js';
import type { LfgListingInput } from '../rankwarden/dto/lfg-listing.dto.js';
import { RankwardenLfgClient } from '../rankwarden/rankwarden-lfg.client.js';
import type { BrowseQuery } from './dto/listing-body.dto.js';
import { BROWSE_SCAN } from './lfg.constants.js';
import type { StoredListing } from './lfg.types.js';

/** A listing about to be posted: Rankwarden gives it its version. */
export type NewListing = StoredListing extends infer L
  ? L extends StoredListing
    ? Omit<L, 'version'>
    : never
  : never;

/**
 * A listing as `lfg_listings` holds it: the listing with `_id` for `id`, the
 * three top-level times as dates, and `requesterIds`, which Rankwarden derives
 * from the three request lists for the `lfg_requester` index.
 */
interface ListingDocument extends Document {
  _id: string;
  createdAt: Date;
  updatedAt: Date;
  expiresAt: Date;
  requesterIds?: string[];
}

/** Retries of a change that met another one, before a 409. */
const CHANGE_ATTEMPTS = 5;

/** The browse filters Mongo applies; `role`, `class` and `spec` are matched after. */
export type BrowseFilter = Pick<
  BrowseQuery,
  'type' | 'region' | 'language' | 'faction' | 'bracket' | 'dungeon' | 'raid' | 'difficulty'
>;

/**
 * Listings in Rankwarden's `lfg_listings`. Reads go straight to MongoDB, as
 * every other read of Rankwarden's data; writes go through Rankwarden's
 * `/lfg/listings` (`RankwardenLfgClient`), since Soulseeker's database user
 * cannot write.
 *
 * - **Ends.** A TTL index on `expiresAt` deletes an ended listing within about
 *   a minute; every read asks `expiresAt > now`, so it is gone at once.
 * - **Changes** are optimistic: read the listing with its `version`, apply the
 *   change, and ask Rankwarden to replace it only if still at that version.
 *   Two replicas approving at once never lose one another's change.
 */
@Injectable()
export class ListingsStore {
  constructor(
    private readonly mongo: MongoService,
    private readonly rankwarden: RankwardenLfgClient,
  ) {}

  private get collection() {
    return this.mongo.collection<ListingDocument>(Collections.LfgListings);
  }

  async create(listing: NewListing): Promise<StoredListing> {
    return (await this.rankwarden.create(listing as LfgListingInput)) as StoredListing;
  }

  /** The listing, or null once it has been removed or has ended. */
  async get(id: string): Promise<StoredListing | null> {
    const doc = await this.collection.findOne({ _id: id, expiresAt: { $gt: new Date() } });
    return doc ? listingOf(doc) : null;
  }

  /**
   * Applies `change` to the listing as it is now, and retries on a concurrent
   * change. `change` may throw to refuse; its error passes through. It must not
   * keep state between calls. Null when the listing is gone.
   */
  async update<T>(
    id: string,
    change: (listing: StoredListing) => { listing: StoredListing; result: T },
  ): Promise<{ listing: StoredListing; result: T } | null> {
    for (let attempt = 0; attempt < CHANGE_ATTEMPTS; attempt++) {
      const current = await this.get(id);
      if (!current) return null;

      const changed = change(current);
      // The version is Rankwarden's: the change names the one it read.
      const next: Partial<StoredListing> = { ...changed.listing };
      delete next.version;
      const outcome = await this.rankwarden.replace(current.version, next as LfgListingInput);
      if (outcome.status === 'written') {
        return { listing: outcome.listing as StoredListing, result: changed.result };
      }
      if (outcome.status === 'gone') return null;
    }

    throw new ConflictException({ message: 'The listing is changing; try again' });
  }

  /** False when there was none. */
  delete(id: string): Promise<boolean> {
    return this.rankwarden.delete(id);
  }

  /** The newest live listings that pass `filter`, at most `BROWSE_SCAN`. */
  async newest(filter: BrowseFilter): Promise<StoredListing[]> {
    const query = browseFilterOf(filter);
    const docs = await this.collection
      .find(query, {
        hint: query.type ? LfgListingIndexes.typeNewest : LfgListingIndexes.newest,
      })
      .sort({ createdAt: -1 })
      .limit(BROWSE_SCAN)
      .toArray();
    return docs.map(listingOf);
  }

  /** An account's live listings. */
  async ownedBy(accountId: string): Promise<StoredListing[]> {
    const docs = await this.collection
      .find(
        { 'owner.accountId': accountId, expiresAt: { $gt: new Date() } },
        { hint: LfgListingIndexes.owner },
      )
      .toArray();
    return docs.map(listingOf);
  }

  /** The live listings an account asked to join, whatever became of the request. */
  async requestedBy(accountId: string): Promise<StoredListing[]> {
    const docs = await this.collection
      .find(
        { requesterIds: accountId, expiresAt: { $gt: new Date() } },
        { hint: LfgListingIndexes.requester },
      )
      .toArray();
    return docs.map(listingOf);
  }
}

function browseFilterOf(filter: BrowseFilter): Filter<ListingDocument> {
  const query: Filter<ListingDocument> = { expiresAt: { $gt: new Date() } };
  // A filter of one type names it, so the type index serves it.
  const type =
    filter.type ??
    (filter.bracket
      ? 'pvp'
      : filter.dungeon
        ? 'mplus'
        : filter.raid || filter.difficulty
          ? 'raid'
          : undefined);
  if (type) query.type = type;
  if (filter.region) query.region = filter.region;
  if (filter.language) query.language = filter.language;
  // A listing for either faction matches both.
  if (filter.faction) query.faction = { $in: [filter.faction, null] };
  if (filter.bracket) query['details.bracket'] = filter.bracket;
  // A listing for any dungeon matches every dungeon.
  if (filter.dungeon) {
    query.$or = [{ 'details.dungeons': { $size: 0 } }, { 'details.dungeons.slug': filter.dungeon }];
  }
  if (filter.raid) query['details.raid.slug'] = filter.raid;
  if (filter.difficulty) query['details.difficulty'] = filter.difficulty;
  return query;
}

function listingOf(doc: ListingDocument): StoredListing {
  const { _id, createdAt, updatedAt, expiresAt, ...rest } = doc;
  // Rankwarden's, for its index: the request lists say the same.
  delete rest.requesterIds;
  return {
    ...rest,
    id: _id,
    createdAt: createdAt.toISOString(),
    updatedAt: updatedAt.toISOString(),
    expiresAt: expiresAt.toISOString(),
  } as unknown as StoredListing;
}
