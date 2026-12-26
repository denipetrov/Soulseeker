import type { Db } from 'mongodb';

import type { FakeResponse, RecordedRequest, Route } from './fake-upstream.js';

type Json = Record<string, unknown>;

/** The indexes Rankwarden creates on `lfg_listings`, which Soulseeker's reads hint by name. */
export async function createLfgIndexes(db: Db): Promise<void> {
  await db.collection('lfg_listings').createIndexes([
    { key: { createdAt: -1 }, name: 'lfg_newest' },
    { key: { type: 1, createdAt: -1 }, name: 'lfg_type_newest' },
    { key: { 'owner.accountId': 1, expiresAt: 1 }, name: 'lfg_owner' },
    { key: { requesterIds: 1, expiresAt: 1 }, name: 'lfg_requester' },
    { key: { expiresAt: 1 }, name: 'lfg_expiry', expireAfterSeconds: 0 },
  ]);
}

const PATH = /^\/rankwarden\/lfg\/listings(?:\/([\w-]+))?$/;
/** What a change may not touch: the listing's identity and its poster. */
const FIXED = ['type', 'region', 'createdAt'] as const;

/**
 * Rankwarden's `/lfg/listings`, as Rankwarden implements it, writing the test
 * database. Validation of
 * the body's shape is left to Soulseeker's own check before sending.
 */
export function rankwardenLfgRoute(db: Db): Route {
  const listings = db.collection<Json & { _id: string }>('lfg_listings');

  return async (request: RecordedRequest): Promise<FakeResponse | undefined> => {
    const match = PATH.exec(request.path);
    if (!match) return undefined;
    const [, id] = match;
    const body = request.body as Json | undefined;
    const now = new Date();

    if (request.method === 'POST' && !id) {
      const listing = body?.listing as Json;
      const doc = documentOf(listing, 1);
      if ((doc.expiresAt as Date) <= now) return invalid('expiresAt is not in the future');
      try {
        await listings.insertOne(doc);
      } catch (error) {
        if ((error as { code?: number }).code === 11000) {
          return { status: 409, body: { message: `Listing ${doc._id} exists` } };
        }
        throw error;
      }
      return stored(doc);
    }

    if (request.method === 'PUT' && id) {
      const { version, listing } = body as { version: number; listing: Json };
      if (listing.id !== id) return invalid('listing.id does not match the path');
      const current = await listings.findOne({ _id: id, expiresAt: { $gt: now } });
      if (!current) return { status: 404, body: { message: `No listing ${id}` } };

      const doc = documentOf(listing, version + 1);
      const owner = (value: Json) => (value.owner as Json).accountId;
      const fixed = (value: unknown) => (value instanceof Date ? value.getTime() : value);
      if (
        owner(doc) !== owner(current) ||
        FIXED.some((key) => fixed(doc[key]) !== fixed(current[key]))
      ) {
        return invalid('type, region, createdAt and owner.accountId cannot change');
      }
      if ((doc.expiresAt as Date) <= now) return invalid('expiresAt is not in the future');

      const result = await listings.replaceOne({ _id: id, version, expiresAt: { $gt: now } }, doc);
      if (result.matchedCount === 0) {
        const still = await listings.findOne({ _id: id, expiresAt: { $gt: now } });
        return still
          ? { status: 412, body: { message: 'The listing has changed', version: still.version } }
          : { status: 404, body: { message: `No listing ${id}` } };
      }
      return stored(doc);
    }

    if (request.method === 'DELETE' && id) {
      const result = await listings.deleteOne({ _id: id, expiresAt: { $gt: now } });
      return result.deletedCount === 1
        ? { status: 200, body: { deleted: true } }
        : { status: 404, body: { message: `No listing ${id}` } };
    }

    return { status: 405, body: { message: 'Method not allowed' } };
  };
}

/** The stored document: `_id` for `id`, Rankwarden's version and requester ids, dates as dates. */
function documentOf(listing: Json, version: number): Json & { _id: string } {
  const { id, ...rest } = listing;
  const requests = ['pending', 'approved', 'rejected'].flatMap((state) =>
    (listing[state] as Json[]).map((entry) => entry.accountId as string),
  );
  return {
    ...rest,
    _id: id as string,
    version,
    createdAt: new Date(listing.createdAt as string),
    updatedAt: new Date(listing.updatedAt as string),
    expiresAt: new Date(listing.expiresAt as string),
    requesterIds: [...new Set(requests)],
  };
}

/** The answer to a write: the listing as JSON, with its version. */
function stored(doc: Json & { _id: string }): FakeResponse {
  const { _id, ...rest } = doc;
  delete rest.requesterIds;
  const iso = (key: string) => (doc[key] as Date).toISOString();
  return {
    status: 200,
    body: {
      listing: {
        ...rest,
        id: _id,
        createdAt: iso('createdAt'),
        updatedAt: iso('updatedAt'),
        expiresAt: iso('expiresAt'),
      },
    },
  };
}

function invalid(message: string): FakeResponse {
  return { status: 400, body: { message } };
}
