import { BadGatewayException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';

import { inRegions } from '../pvp/world.js';
import { UpstreamProvider } from './health/upstream-provider.js';
import { attemptsLabel, attemptsSpent, isEmptyBody } from './http/upstream-response.js';
import { afterResponse, drainAfterResponse } from './logging/after-response.js';
import { RunKind } from './logging/run-kind.js';
import { BudgetSpentException, upstreamFailure } from './quota/budget-spent.exception.js';
import { BudgetExhaustedError } from './quota/request-budget.js';
import { isoOrNull } from './utils/time.js';

describe('upstreamFailure', () => {
  it('is a 503 for a spent budget, also wrapped as got wraps it', () => {
    const spent = new BudgetExhaustedError(UpstreamProvider.RaiderIo, 'minute', 900);
    const wrapped = new Error('request failed', { cause: spent });

    for (const error of [spent, wrapped]) {
      const failure = upstreamFailure('Raider.io', 'this run', error);
      expect(failure.exception).toBeInstanceOf(BudgetSpentException);
      expect(failure.exception.message).toBe(
        'The Raider.io request budget is spent and this run is not cached; retry later.',
      );
      expect(failure.reason).toBe(spent.message);
    }
  });

  it('is a 502 for anything else', () => {
    const failure = upstreamFailure('Blizzard', 'this character', new Error('socket hang up'));

    expect(failure.exception).toBeInstanceOf(BadGatewayException);
    expect(failure.exception.message).toBe('Blizzard could not be reached; retry later.');
    expect(failure.reason).toContain('socket hang up');
  });
});

describe('upstream response helpers', () => {
  it('tells an empty body', () => {
    expect(['', null, undefined, {}, 0].map(isEmptyBody)).toEqual([true, true, true, false, false]);
  });

  it('counts one attempt for an error got did not retry, and words it', () => {
    expect(attemptsSpent(new Error('x'))).toBe(1);
    expect(attemptsLabel(1)).toBe('1 attempt');
    expect(attemptsLabel(3)).toBe('3 attempts');
  });
});

describe('inRegions', () => {
  it('is an equality for one region and $in for several', () => {
    expect(inRegions(['eu'])).toBe('eu');
    expect(inRegions(['us', 'eu'])).toEqual({ $in: ['us', 'eu'] });
  });
});

describe('isoOrNull', () => {
  it('answers ISO for a date or a date string, null for nothing', () => {
    expect(isoOrNull(new Date('2026-12-16T10:00:00Z'))).toBe('2026-12-16T10:00:00.000Z');
    expect(isoOrNull('2026-12-16T10:00:00Z')).toBe('2026-12-16T10:00:00.000Z');
    expect([null, undefined].map(isoOrNull)).toEqual([null, null]);
  });
});

describe('afterResponse', () => {
  it('runs the work after the current turn, and hands a failure to onError', async () => {
    const order: string[] = [];
    const failed = vi.fn();
    const done = new Promise<void>((resolve) => {
      afterResponse(
        RunKind.Sync,
        async () => {
          order.push('work');
          throw new Error('boom');
        },
        (error) => {
          failed(error);
          resolve();
        },
      );
    });
    order.push('caller');

    await done;
    expect(order).toEqual(['caller', 'work']);
    expect(failed).toHaveBeenCalledWith(expect.objectContaining({ message: 'boom' }));
  });

  it('is waited for at shutdown, up to the timeout', async () => {
    let finished = false;
    afterResponse(
      RunKind.Sync,
      async () => {
        await new Promise((resolve) => setTimeout(resolve, 30));
        finished = true;
      },
      () => undefined,
    );

    expect(await drainAfterResponse(1000)).toBe(0);
    expect(finished).toBe(true);

    let release!: () => void;
    afterResponse(
      RunKind.Sync,
      () => new Promise<void>((resolve) => (release = resolve)),
      () => undefined,
    );
    expect(await drainAfterResponse(20)).toBe(1);

    release();
    expect(await drainAfterResponse(1000)).toBe(0);
  });
});
