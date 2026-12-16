/**
 * Starts a read now, to be awaited later: alongside other work, but with the
 * order of failures kept. The promise is returned as it is, so awaiting it
 * still throws; a rejection nobody gets to await (the request failed first,
 * with a 400 or 404) is not reported as unhandled.
 */
export function startEarly<T>(promise: Promise<T>): Promise<T> {
  promise.catch(() => undefined);

  return promise;
}
