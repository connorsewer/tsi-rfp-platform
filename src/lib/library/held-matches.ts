import type { Db } from "@/lib/domain/db";
import { log } from "@/lib/log/logger";

/**
 * Speed (APPROVE-STALL, 23 Nov): a match that is slow to work out (a library search per item) is kept per item, and
 * a change to what it was matched against never works every item out again inside a request. The request reads the
 * match it holds; one pass in the background works the held ones out again in short slices, so the server keeps
 * answering while it runs. An item nobody held yet is worked out at once, so a new item is never without a match.
 *
 * Before this, one library change (an approval that reaches the Library, an edit) made the next page work out every
 * Inbox candidate again, about 7 to 10 s on live with every request waiting behind it.
 */

export type Step = () => void;

/** How a pass runs its next slice: after the waiting requests (setImmediate). Tests run it at once. */
let schedule: (step: Step) => void = process.env.VITEST ? (step) => step() : (step) => void setImmediate(step);

/** Tests hold the slices to read what a request sees before the pass. Returns the scheduler it replaced. */
export function setRefreshScheduler(next: (step: Step) => void): (step: Step) => void {
  const was = schedule;
  schedule = next;
  return was;
}

/** One slice of a pass: short enough that a request waits at most this long for it. */
const SLICE_MS = 15;
/** An item nobody read for this long is no longer kept (a candidate decided, an answer replaced). */
const IDLE_DROP_MS = 60 * 60_000;

interface Entry<R, M> {
  raw: R;
  match: M;
  /** The stamp of what it was matched against. */
  stamp: string;
  /** When a request last read it. */
  used: number;
}

interface Store<R, M> {
  stamp: string;
  byKey: Map<string, Entry<R, M>>;
  running: boolean;
}

export interface HeldMatches<R, M> {
  /** Each item's match as held, and at once for an item nobody held. A stamp that moved starts a pass in the background. */
  reader(db: Db, stamp: string): (raw: R) => M;
  /** Works these items out again now, for a caller that just changed what their matches read. */
  refreshNow(db: Db, raws: readonly R[]): void;
}

export function heldMatches<R, M>(opts: { name: string; key: (raw: R) => string; matcher: (db: Db) => (raw: R) => M }): HeldMatches<R, M> {
  const stores = new WeakMap<Db, Store<R, M>>();
  const storeOf = (db: Db): Store<R, M> => {
    let s = stores.get(db);
    if (!s) stores.set(db, (s = { stamp: "", byKey: new Map(), running: false }));
    return s;
  };

  /** One pass over the held items whose stamp is not the store's; it goes round again for any that went stale meanwhile. */
  function refresh(db: Db, s: Store<R, M>): void {
    if (s.running) return;
    s.running = true;
    let match: ((raw: R) => M) | null = null;
    let todo: [string, Entry<R, M>][] = [];
    let i = 0;
    const stale = () => [...s.byKey].filter(([, e]) => e.stamp !== s.stamp);
    todo = stale();
    const step: Step = () => {
      const until = performance.now() + SLICE_MS;
      const now = Date.now();
      while (performance.now() < until) {
        if (i >= todo.length) {
          todo = stale();
          i = 0;
          // A new stamp reads its own signals.
          match = null;
          if (!todo.length) {
            s.running = false;
            return;
          }
        }
        const [k, e] = todo[i++];
        // Worked out by a request meanwhile, or dropped.
        if (s.byKey.get(k) !== e || e.stamp === s.stamp) continue;
        if (now - e.used > IDLE_DROP_MS) {
          s.byKey.delete(k);
          continue;
        }
        const stamp = s.stamp;
        try {
          match ??= opts.matcher(db);
          s.byKey.set(k, { ...e, match: match(e.raw), stamp });
        } catch (err) {
          // The held match stays; the next stamp tries again.
          log.error("library", "held match refresh failed", { matches: opts.name, err });
          s.byKey.set(k, { ...e, stamp });
        }
      }
      schedule(step);
    };
    schedule(step);
  }

  return {
    reader(db, stamp) {
      const s = storeOf(db);
      if (s.stamp !== stamp) {
        s.stamp = stamp;
        if (s.byKey.size) refresh(db, s);
      }
      let match: ((raw: R) => M) | null = null;
      return (raw) => {
        const k = opts.key(raw);
        const now = Date.now();
        const held = s.byKey.get(k);
        if (held) {
          held.used = now;
          return held.match;
        }
        match ??= opts.matcher(db);
        const m = match(raw);
        s.byKey.set(k, { raw, match: m, stamp: s.stamp, used: now });
        return m;
      };
    },
    refreshNow(db, raws) {
      const s = storeOf(db);
      const match = opts.matcher(db);
      const now = Date.now();
      for (const raw of raws) s.byKey.set(opts.key(raw), { raw, match: match(raw), stamp: s.stamp, used: now });
    },
  };
}
