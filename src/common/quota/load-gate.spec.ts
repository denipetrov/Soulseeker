import { ServiceUnavailableException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';

import { BudgetSpentException, upstreamFailure } from './budget-spent.exception.js';
import { LoadGate, LoadGateFullError, loadGateErrorOf } from './load-gate.js';

/** A load that runs until `finish` is called. */
function heldLoad() {
  let finish!: (value: string) => void;
  const done = new Promise<string>((resolve) => (finish = resolve));
  return { load: () => done, finish };
}

describe('LoadGate', () => {
  it('runs up to its limit at once and refuses the next without running it', async () => {
    const gate = new LoadGate('test loads', { limit: 2 });
    const first = heldLoad();
    const second = heldLoad();
    let ran = false;

    const running = [gate.run(first.load), gate.run(second.load)];
    expect(gate.inUse).toBe(2);

    await expect(
      gate.run(async () => {
        ran = true;
      }),
    ).rejects.toBeInstanceOf(LoadGateFullError);
    expect(ran).toBe(false);

    first.finish('a');
    second.finish('b');
    expect(await Promise.all(running)).toEqual(['a', 'b']);
    expect(gate.inUse).toBe(0);
  });

  it('frees the slot of a load that fails', async () => {
    const gate = new LoadGate('test loads', { limit: 1 });

    await expect(gate.run(() => Promise.reject(new Error('boom')))).rejects.toThrow('boom');

    expect(gate.inUse).toBe(0);
    expect(await gate.run(async () => 'next')).toBe('next');
  });

  it('lets a load past the limit wait, and hands it the first slot that frees', async () => {
    const gate = new LoadGate('test loads', { limit: 1, waitMs: 1_000, maxWaiting: 1 });
    const first = heldLoad();
    const running = gate.run(first.load);

    const waiting = gate.run(async () => 'second');
    expect(gate.queued).toBe(1);

    first.finish('first');
    expect(await running).toBe('first');
    expect(await waiting).toBe('second');
    // The slot went straight to the waiter: never more than the limit at once.
    expect(gate.inUse).toBe(0);
    expect(gate.queued).toBe(0);
  });

  it('refuses a waiting load once its wait runs out, without running it', async () => {
    const gate = new LoadGate('test loads', { limit: 1, waitMs: 20, maxWaiting: 1 });
    const first = heldLoad();
    const running = gate.run(first.load);
    let ran = false;

    await expect(
      gate.run(async () => {
        ran = true;
      }),
    ).rejects.toBeInstanceOf(LoadGateFullError);
    expect(ran).toBe(false);
    expect(gate.queued).toBe(0);

    first.finish('first');
    await running;
    expect(gate.inUse).toBe(0);
  });

  it('refuses at once when as many loads wait as may', async () => {
    const gate = new LoadGate('test loads', { limit: 1, waitMs: 1_000, maxWaiting: 1 });
    const first = heldLoad();
    const running = gate.run(first.load);
    const waiting = gate.run(async () => 'second');

    await expect(gate.run(async () => 'third')).rejects.toBeInstanceOf(LoadGateFullError);

    first.finish('first');
    await Promise.all([running, waiting]);
    expect(gate.inUse).toBe(0);
  });

  it('is found behind a wrapping error', () => {
    const full = new LoadGateFullError('test loads', 1);

    expect(loadGateErrorOf(full)).toBe(full);
    expect(loadGateErrorOf(new Error('wrapped', { cause: full }))).toBe(full);
    expect(loadGateErrorOf(new Error('other'))).toBeNull();
  });

  it('is answered with 503 and a short Retry-After', () => {
    const { exception, reason } = upstreamFailure(
      'Blizzard',
      'this character',
      new LoadGateFullError('PvP character loads', 4),
    );

    expect(exception).toBeInstanceOf(BudgetSpentException);
    expect(exception).toBeInstanceOf(ServiceUnavailableException);
    expect((exception as BudgetSpentException).retryAfterSeconds).toBe(10);
    expect(reason).toBe('PvP character loads busy: 4 loads already running on this replica');
  });
});
