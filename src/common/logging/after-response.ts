import { withRunId } from '@denipetrov/spirit-link/logging';

import type { RunKind } from './run-kind.js';

/** Work started by `afterResponse` and not finished yet, on this replica. */
const pending = new Set<Promise<void>>();

/**
 * Work that follows an answer and must not delay it: started on the next turn
 * of the event loop, as its own run (its log lines carry their own id), never
 * awaited by the caller. A failure goes to `onError`, never to the caller.
 *
 * It is tracked until it ends, so a replica shutting down waits for it
 * (`AfterResponseDrain`) instead of dropping a sync or its 409 backoff.
 */
export function afterResponse(
  kind: RunKind,
  work: () => Promise<void>,
  onError: (error: unknown) => void,
): void {
  const task = new Promise<void>((resolve) => {
    setImmediate(() => {
      void Promise.resolve(
        withRunId(kind, async () => {
          try {
            await work();
          } catch (error) {
            try {
              onError(error);
            } catch {
              // A failing error handler must not leave the task open.
            }
          }
        }),
      ).finally(resolve);
    });
  });

  pending.add(task);
  void task.finally(() => pending.delete(task));
}

/**
 * Waits for the work `afterResponse` started, at most `timeoutMs`. Answers how
 * many tasks were still running when it stopped waiting.
 */
export async function drainAfterResponse(timeoutMs: number): Promise<number> {
  if (pending.size === 0) return 0;

  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, timeoutMs);
  });
  await Promise.race([Promise.allSettled([...pending]), timeout]);
  clearTimeout(timer);

  return pending.size;
}
