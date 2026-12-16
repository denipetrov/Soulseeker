import { Injectable, type BeforeApplicationShutdown } from '@nestjs/common';
import { RunLogger } from '@denipetrov/spirit-link/logging';

import { drainAfterResponse } from './after-response.js';

/**
 * How long a replica shutting down waits for its background work (syncs to
 * Rankwarden and their 409 backoff, account links). Inside the pod's
 * `terminationGracePeriodSeconds` (30) with the `preStop` pause (5) before it.
 */
export const AFTER_RESPONSE_DRAIN_MS = 15_000;

/**
 * Lets background work finish before the replica stops: Nest calls this
 * before any `onApplicationShutdown`, so MongoDB and Redis are still open.
 */
@Injectable()
export class AfterResponseDrain implements BeforeApplicationShutdown {
  private readonly logger = new RunLogger(AfterResponseDrain.name);

  async beforeApplicationShutdown(): Promise<void> {
    const left = await drainAfterResponse(AFTER_RESPONSE_DRAIN_MS);
    if (left > 0) this.logger.warn(`Shutting down with ${left} background task(s) unfinished`);
  }
}
