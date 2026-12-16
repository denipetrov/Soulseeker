import { RequestError } from 'got';

/**
 * Pieces the Blizzard and Raider.io HTTP clients share. Each client keeps its
 * own catch block: which statuses count as the upstream answering, and what
 * must be redacted from a message, differ between them.
 */

/**
 * Whether a parsed body carries nothing at all. `got` resolves an empty body
 * to `''` rather than raising, and a gateway shedding load answers exactly so.
 */
export function isEmptyBody(payload: unknown): boolean {
  return payload === '' || payload === null || payload === undefined;
}

/** Requests actually spent on a failure — got counts retries from zero. */
export function attemptsSpent(error: unknown): number {
  return error instanceof RequestError ? (error.request?.retryCount ?? 0) + 1 : 1;
}

/** `1 attempt`, `3 attempts`. */
export const attemptsLabel = (attempts: number): string =>
  `${attempts} ${attempts === 1 ? 'attempt' : 'attempts'}`;
