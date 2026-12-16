import { withRunId } from '@denipetrov/spirit-link/logging';

import type { RunKind } from './run-kind.js';

/**
 * Work that follows an answer and must not delay it: started on the next turn
 * of the event loop, as its own run (its log lines carry their own id), never
 * awaited. A failure goes to `onError`, never to the caller.
 */
export function afterResponse(
  kind: RunKind,
  work: () => Promise<void>,
  onError: (error: unknown) => void,
): void {
  setImmediate(() => {
    void withRunId(kind, async () => {
      try {
        await work();
      } catch (error) {
        onError(error);
      }
    });
  });
}
