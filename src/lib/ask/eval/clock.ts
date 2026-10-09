/**
 * docs/evals/ask.md, "The fixture": a scenario runs on a fixed clock, so the same turn produces the
 * same tool results and the same stored step. Lib code reads the time with `new Date()` and
 * `Date.now()` all over, so the runner stops the clock itself rather than threading a `now`
 * through every call. `performance.now()` stops too: a step's measured time is in the activity a
 * page shows, so a live step and its replay have to measure the same. Timers still run: a turn's
 * heartbeat and a provider's retry wait as usual.
 */

/** Runs `fn` with `new Date()`, `Date.now()` and `performance.now()` held, and puts the real clocks back after. */
export async function frozenAt<T>(at: Date, fn: () => Promise<T>): Promise<T> {
  const Real = globalThis.Date;
  const fixed = at.getTime();
  class Frozen extends Real {
    constructor(...args: unknown[]) {
      if (args.length) super(...(args as [string | number | Date]));
      else super(fixed);
    }
    static now() {
      return fixed;
    }
    // A date made before the clock stopped is still a Date.
    static [Symbol.hasInstance](value: unknown) {
      return value instanceof Real;
    }
  }
  globalThis.Date = Frozen as unknown as DateConstructor;
  const ticks = performance.now();
  Object.defineProperty(performance, "now", { value: () => ticks, configurable: true, writable: true });
  try {
    return await fn();
  } finally {
    globalThis.Date = Real;
    // The real one is the prototype's.
    delete (performance as { now?: unknown }).now;
  }
}
