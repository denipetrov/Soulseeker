/**
 * The load was not started because this replica already runs as many of its
 * kind as it may, and no slot came free in time. Answered like a spent budget:
 * the stale copy if one is kept, else 503 with a short Retry-After.
 */
export class LoadGateFullError extends Error {
  constructor(
    readonly gate: string,
    readonly limit: number,
  ) {
    super(`${gate} busy: ${limit} loads already running on this replica`);
    this.name = 'LoadGateFullError';
  }
}

/** The gate error behind a failed load, if that is what failed it. */
export function loadGateErrorOf(error: unknown): LoadGateFullError | null {
  if (error instanceof LoadGateFullError) return error;
  if (error instanceof Error && error.cause instanceof LoadGateFullError) return error.cause;

  return null;
}

export interface LoadGateOptions {
  /** Loads that run at once. */
  limit: number;
  /** How long a load past the limit waits for a slot; 0 refuses it at once. */
  waitMs?: number;
  /** Loads that may wait at once; one more is refused at once. */
  maxWaiting?: number;
}

interface Waiter {
  resolve: () => void;
  timer: NodeJS.Timeout;
}

/**
 * At most `limit` loads of one kind at once on this replica. One past that
 * waits up to `waitMs` for a slot, first come first served, with at most
 * `maxWaiting` waiting; otherwise it is refused without running.
 *
 * The request budget alone does not bound a burst: a page that finds the
 * per-second window full waits for it to roll, holding everything it has read
 * so far. On 25 Dec 2026 ~1,500 uncached character pages were asked in a
 * minute from 2,161 addresses; each waited on the budget with its Blizzard
 * payloads in memory until the replica was OOM-killed, and Farseer with it.
 * A load waiting here has read nothing yet, so waiting is cheap, and the wait
 * is short: a visitor gets the page when a slot frees within a second or two
 * instead of a 503, while a burst still cannot grow the heap.
 *
 * Per replica, in memory: what it protects is this process's heap.
 */
export class LoadGate {
  private active = 0;
  private readonly waiting: Waiter[] = [];
  private readonly limit: number;
  private readonly waitMs: number;
  private readonly maxWaiting: number;

  constructor(
    readonly name: string,
    options: LoadGateOptions,
  ) {
    this.limit = options.limit;
    this.waitMs = options.waitMs ?? 0;
    this.maxWaiting = options.maxWaiting ?? 0;
  }

  /** Loads running now. */
  get inUse(): number {
    return this.active;
  }

  /** Loads waiting for a slot now. */
  get queued(): number {
    return this.waiting.length;
  }

  /** Runs `load`, or throws `LoadGateFullError` without running it. */
  async run<T>(load: () => Promise<T>): Promise<T> {
    if (this.active < this.limit) this.active += 1;
    else await this.slot();

    try {
      return await load();
    } finally {
      this.release();
    }
  }

  /** Resolves once a running load hands its slot over; rejects when none does in time. */
  private slot(): Promise<void> {
    if (this.waitMs === 0 || this.waiting.length >= this.maxWaiting) {
      return Promise.reject(new LoadGateFullError(this.name, this.limit));
    }

    return new Promise((resolve, reject) => {
      const waiter: Waiter = {
        resolve,
        timer: setTimeout(() => {
          const index = this.waiting.indexOf(waiter);
          if (index !== -1) this.waiting.splice(index, 1);
          reject(new LoadGateFullError(this.name, this.limit));
        }, this.waitMs),
      };
      this.waiting.push(waiter);
    });
  }

  /** Hands the slot to the first waiter, so `active` never dips below a queue. */
  private release(): void {
    const next = this.waiting.shift();
    if (!next) {
      this.active -= 1;
      return;
    }

    clearTimeout(next.timer);
    next.resolve();
  }
}
