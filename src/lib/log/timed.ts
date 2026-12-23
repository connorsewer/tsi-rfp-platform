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
 * How long a read on every page may take before its time is logged. Below this, a read is too quick to be the cause of
 * a slow page. Above it, the read is worth a look.
 */
export const SLOW_READ_MS = 250;

/** Runs one named part of a read. `splits().part` times it; `untimed` is for a caller that logs nothing. */
export type Part = <T>(name: string, f: () => T) => T;
export const untimed: Part = (_name, f) => f();

/**
 * Times the named parts of one read, then logs them on one line when the whole read took at least `atLeast` ms, so a
 * slow read says which part was slow without a line per part on every page.
 */
export function splits() {
  const start = performance.now();
  const ms: Record<string, number> = {};
  return {
    part<T>(name: string, f: () => T): T {
      const t = performance.now();
      try {
        return f();
      } finally {
        ms[name] = Math.round((ms[name] ?? 0) + performance.now() - t);
      }
    },
    log(scope: string, message: string, fields: Fields, atLeast: number): void {
      const total = Math.round(performance.now() - start);
      if (total >= atLeast) log.info(scope, message, { ...fields, ms: total, parts: ms });
    },
  };
}
