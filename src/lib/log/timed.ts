import { log } from "./logger";

type Fields = Record<string, unknown>;

/**
 * Runs `f` and logs one info line with how long it took (`ms`), plus any fields its result gives. A promise is timed
 * until it settles. With `atLeast`, a run faster than that many milliseconds logs nothing, so a read on every page
 * can be watched without a line per request.
 */
export function timed<T>(scope: string, message: string, f: () => T, fields: (result: Awaited<T>) => Fields = () => ({}), atLeast = 0): T {
  const start = performance.now();
  const done = (result: Awaited<T>) => {
    const ms = Math.round(performance.now() - start);
    if (ms >= atLeast) log.info(scope, message, { ...fields(result), ms });
  };
  const result = f();
  if (result instanceof Promise) return result.then((r: Awaited<T>) => (done(r), r)) as T;
  done(result as Awaited<T>);
  return result;
}

/**
 * How long a read on every page may take before its time is logged. 20 ms found the side menu's 0.7 s (#1052, #1128)
 * and logged most page loads; at 250 ms only a read worth a look is logged, as the 10 s Approve reads of 23 Nov were.
 */
export const SLOW_READ_MS = 250;
