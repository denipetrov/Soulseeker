import { BadGatewayException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import got, { HTTPError, type Got } from 'got';
import { DependencyHealth } from '@denipetrov/spirit-link/health';
import { RunLogger } from '@denipetrov/spirit-link/logging';
import type { ZodType } from 'zod';

import { UpstreamProvider } from '../common/health/upstream-provider.js';
import { describeError } from '../common/utils/errors.js';
import type { Env } from '../config/env.schema.js';
import {
  createLfgListingSchema,
  replaceLfgListingSchema,
  storedLfgListingSchema,
  type LfgListingInput,
} from './dto/lfg-listing.dto.js';

/** A listing as Rankwarden stored it: what was sent, with its new `version`. */
export type StoredLfgListing = LfgListingInput & { version: number };

/** What a replace came to: written, or refused because the listing moved on or went. */
export type ReplaceOutcome =
  { status: 'written'; listing: StoredLfgListing } | { status: 'stale' | 'gone' };

const ENDPOINT = 'lfg/listings';

/**
 * Writes Looking for group listings through Rankwarden (`/lfg/listings`), which
 * keeps them in MongoDB's `lfg_listings`. Soulseeker reads that collection
 * directly, as every other one; only writes go through Rankwarden.
 *
 * Unlike `RankwardenSyncClient`, a person waits on every call: one attempt,
 * and a failure throws a 502 the front end shows ("try again"). The answers
 * Rankwarden designs (404 gone, 412 stale) come back as values.
 */
@Injectable()
export class RankwardenLfgClient {
  private readonly logger = new RunLogger(RankwardenLfgClient.name);
  private readonly client: Got;

  constructor(
    config: ConfigService<Env, true>,
    private readonly health: DependencyHealth<UpstreamProvider>,
  ) {
    this.client = got.extend({
      prefixUrl: config.get('RANKWARDEN_BASE_URL', { infer: true }),
      timeout: { request: config.get('RANKWARDEN_TIMEOUT_MS', { infer: true }) },
      // A retried write could land twice; the caller re-reads and decides.
      retry: { limit: 0 },
      headers: { accept: 'application/json' },
    });
  }

  /** `POST /lfg/listings`: stores a new listing at version 1. */
  async create(listing: LfgListingInput): Promise<StoredLfgListing> {
    const body = this.checked(createLfgListingSchema, { listing });
    const answer = await this.call('POST', ENDPOINT, body);
    if (answer.status >= 300) throw this.failure(`HTTP ${answer.status}: ${answer.text}`);

    return this.storedOf(answer.json);
  }

  /**
   * `PUT /lfg/listings/:id`: replaces the listing only if Rankwarden still holds
   * it at `version`. `stale` (412) when it changed since it was read: read it
   * again and redo the change. `gone` (404) when it was removed or has ended.
   */
  async replace(version: number, listing: LfgListingInput): Promise<ReplaceOutcome> {
    const body = this.checked(replaceLfgListingSchema, { version, listing });
    const answer = await this.call('PUT', `${ENDPOINT}/${encodeURIComponent(listing.id)}`, body);
    if (answer.status === 412) return { status: 'stale' };
    if (answer.status === 404) return { status: 'gone' };
    if (answer.status >= 300) throw this.failure(`HTTP ${answer.status}: ${answer.text}`);

    return { status: 'written', listing: this.storedOf(answer.json) };
  }

  /** `DELETE /lfg/listings/:id`: false when there was none (404). */
  async delete(id: string): Promise<boolean> {
    const answer = await this.call('DELETE', `${ENDPOINT}/${encodeURIComponent(id)}`);
    if (answer.status === 404) return false;
    if (answer.status >= 300) throw this.failure(`HTTP ${answer.status}: ${answer.text}`);

    return true;
  }

  private checked<T>(schema: ZodType<T>, input: T): T {
    const parsed = schema.safeParse(input);
    if (!parsed.success) {
      // A bug on this side: Rankwarden would refuse it with a 400.
      this.logger.error(`LFG write refused before sending: ${describeError(parsed.error)}`);
      throw new BadGatewayException({ message: 'The listing could not be saved' });
    }
    return parsed.data;
  }

  private storedOf(json: unknown): StoredLfgListing {
    const parsed = storedLfgListingSchema.safeParse(json);
    if (!parsed.success) {
      throw this.failure(`unexpected answer: ${describeError(parsed.error)}`);
    }
    return parsed.data.listing as StoredLfgListing;
  }

  /**
   * One attempt. 400, 404, 409 and 412 are Rankwarden answering as designed
   * and count as healthy; a 400 is still logged at error, since it means the
   * two schemas have drifted.
   */
  private async call(
    method: 'POST' | 'PUT' | 'DELETE',
    path: string,
    json?: unknown,
  ): Promise<{ status: number; json: unknown; text: string }> {
    const startedAt = Date.now();
    try {
      const response = await this.client(path, { method, ...(json ? { json } : {}) });
      this.health.recordSuccess(UpstreamProvider.Rankwarden, ENDPOINT, Date.now() - startedAt);
      return { status: response.statusCode, json: parseJson(response.body), text: '' };
    } catch (error) {
      if (!(error instanceof HTTPError)) {
        const reason = describeError(error);
        this.health.recordFailure(UpstreamProvider.Rankwarden, ENDPOINT, reason);
        throw this.failure(reason);
      }

      const status = error.response.statusCode;
      const text = String(error.response.body).slice(0, 500);
      if ([400, 404, 409, 412].includes(status)) {
        this.health.recordSuccess(UpstreamProvider.Rankwarden, ENDPOINT, Date.now() - startedAt);
      } else {
        this.health.recordFailure(UpstreamProvider.Rankwarden, ENDPOINT, text, status);
      }
      if (status === 400) this.logger.error(`LFG ${method} ${path} refused as invalid: ${text}`);

      return { status, json: parseJson(String(error.response.body)), text };
    }
  }

  private failure(reason: string): BadGatewayException {
    this.logger.warn(`LFG write failed: ${reason}`);
    return new BadGatewayException({ message: 'The listing could not be saved; try again' });
  }
}

function parseJson(body: unknown): unknown {
  if (typeof body !== 'string' || body === '') return undefined;
  try {
    return JSON.parse(body);
  } catch {
    return undefined;
  }
}
