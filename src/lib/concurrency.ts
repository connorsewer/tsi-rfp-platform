/**
 * `items.map(fn)` with at most `limit` calls in flight, results in input order. For judge
 * calls: each is a short network round trip, so a draft's checks finish in about the time
 * of its slowest few instead of the sum of all of them.
 */
export async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, worker));
  return out;
}

/**
 * Lanes several calls share: at most `limit` run at once and the rest wait their turn, in order.
 * A call marked `ahead` waits in its own line, served first and in order, for work other work waits
 * on (the next step of a chain). After `stop`, a waiting call is refused with the reason and none starts; a running one
 * finishes, so nothing is left running once its caller has settled every call it made.
 */
export interface Lanes {
  run<T>(fn: () => Promise<T>, opts?: { ahead?: boolean }): Promise<T>;
  stop(reason: unknown): void;
}

export function lanes(limit: number): Lanes {
  const width = Math.max(1, limit);
  const ahead: Array<() => void> = [];
  const rest: Array<() => void> = [];
  let running = 0;
  let stopped: { reason: unknown } | null = null;
  const next = () => {
    while (running < width && (ahead.length || rest.length)) (ahead.shift() ?? rest.shift())!();
  };
  return {
    run<T>(fn: () => Promise<T>, opts: { ahead?: boolean } = {}) {
      return new Promise<T>((resolve, reject) => {
        const start = () => {
          if (stopped) return reject(stopped.reason);
          running++;
          Promise.resolve()
            .then(fn)
            .then(resolve, reject)
            .finally(() => {
              running--;
              next();
            });
        };
        (opts.ahead ? ahead : rest).push(start);
        next();
      });
    },
    stop(reason) {
      if (stopped) return;
      stopped = { reason };
      for (const start of [...ahead.splice(0), ...rest.splice(0)]) start();
    },
  };
}

/** `Promise.all` that waits for every promise to settle before it throws the first failure, so none is still running. */
export async function allSettledThenThrow<T>(promises: readonly Promise<T>[]): Promise<T[]> {
  const settled = await Promise.allSettled(promises);
  const failed = settled.find((s): s is PromiseRejectedResult => s.status === "rejected");
  if (failed) throw failed.reason;
  return settled.map((s) => (s as PromiseFulfilledResult<T>).value);
}
