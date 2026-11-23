import type { Db } from "@/lib/domain/db";
import { log } from "@/lib/log/logger";

/**
 * A match that is slow to work out (a library search per item) is kept per item, and a change to what it was matched
 * against never works every item out again inside a request. A page reads the match it holds; one pass in the
 * background works the held ones out again in short slices, so the server keeps answering while it runs. An item
 * nobody held yet is worked out at once, so a new item is never without a match. A caller that acts on a match
 * without a person looking (the carry into the library, a paid read) asks for it fresh.
 *
 * The matches are kept in the database (`held_matches`) as well as in memory. Each part of the server (pages, API
 * routes, instrumentation) has its own copy of this module, and a deploy starts a new process; with memory alone, each
 * copy worked out every item again inside its first request (live, 23 Nov: about 1,500 Inbox candidates, 27 to 35 s,
 * with every other request waiting). A copy loads the rows on its first read, and a pass takes a row another copy
 * already worked out at the current stamp instead of working it out again. Items and matches must be plain JSON.
 */

export type Step = () => void;

/** Outside the server (scripts, evals, tests) a pass runs to its end at once, in a loop, so their results stay exact. */
const queued: Step[] = [];
let draining = false;
function runNow(step: Step): void {
  queued.push(step);
  if (draining) return;
  draining = true;
  try {
    while (queued.length) queued.shift()!();
  } finally {
    draining = false;
  }
}

/** How a pass runs its next slice: in the server, after the waiting requests (setImmediate); elsewhere at once. */
let schedule: ((step: Step) => void) | null = null;
const scheduler = (): ((step: Step) => void) => (schedule ??= process.env.NEXT_RUNTIME === "nodejs" ? (step) => void setImmediate(step) : runNow);

/** Tests hold the slices to read what a request sees before the pass. Returns the scheduler it replaced. */
export function setRefreshScheduler(next: (step: Step) => void): (step: Step) => void {
  const was = scheduler();
  schedule = next;
  return was;
}

/** One slice of a pass: short enough that a request waits at most this long for it. */
const SLICE_MS = 15;
/** An item nobody read for this long is no longer kept (a candidate decided, an answer replaced). */
const IDLE_DROP_MS = 60 * 60_000;
/** How often a read sweeps out the items nobody reads any more. */
const SWEEP_MS = 5 * 60_000;
/** A stored row nobody worked out again for this long is deleted (an item decided, or its words replaced). */
const STORED_DROP_MS = 14 * 24 * 60 * 60_000;
/** Matches worked out inside one read for at least this long are logged, with how many. */
const SLOW_INLINE_MS = 200;

/** The rows behind one held-matches name, read and written through the connection's own client. */
function rowsOf(db: Db, name: string) {
  const c = db.$client;
  const all = c.prepare("SELECT key, stamp, raw, match FROM held_matches WHERE name = ?");
  const one = c.prepare("SELECT stamp, match FROM held_matches WHERE name = ? AND key = ?");
  const upsert = c.prepare(
    "INSERT INTO held_matches (name, key, stamp, raw, match, put_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (name, key) DO UPDATE SET stamp = excluded.stamp, raw = excluded.raw, match = excluded.match, put_at = excluded.put_at",
  );
  const sweep = c.prepare("DELETE FROM held_matches WHERE name = ? AND put_at < ?");
  /** A failed store write never fails a read: the match is still held in memory. */
  const safely = <T>(what: string, f: () => T, otherwise: T): T => {
    try {
      return f();
    } catch (err) {
      log.error("library", "held matches store failed", { matches: name, what, err });
      return otherwise;
    }
  };
  return {
    all: () => safely("load", () => all.all(name) as Array<{ key: string; stamp: string; raw: string; match: string }>, []),
    one: (key: string) => safely("read", () => one.get(name, key) as { stamp: string; match: string } | undefined, undefined),
    put: (key: string, stamp: string, raw: unknown, match: unknown, at: number) => void safely("write", () => upsert.run(name, key, stamp, JSON.stringify(raw), JSON.stringify(match), at), null),
    sweep: (before: number) => void safely("sweep", () => sweep.run(name, before), null),
  };
}

interface Entry<R, M> {
  raw: R;
  match: M;
  /** The stamp of what it was matched against. */
  stamp: string;
  /** The stamp a background pass last failed to work it out at: the pass leaves it until the stamp moves again. */
  failed?: string;
  /** When a request last read it. */
  used: number;
}

interface Store<R, M> {
  stamp: string;
  byKey: Map<string, Entry<R, M>>;
  running: boolean;
  /** Moves each time a held match is worked out, so a count kept from the held matches knows to read them again. */
  generation: number;
  swept: number;
  rows: ReturnType<typeof rowsOf>;
}

export interface HeldMatches<R, M> {
  /**
   * Each item's match as held, and at once for an item nobody held. A stamp that moved starts a pass in the
   * background. With `fresh` (every item, or the items it names), a held match from an older stamp is worked out
   * again at once instead.
   */
  reader(db: Db, stamp: string, opts?: { fresh?: boolean | ((raw: R) => boolean) }): (raw: R) => M;
  /** Works these items out again now, for a caller that just changed what their matches read. */
  refreshNow(db: Db, raws: readonly R[]): void;
  /** Moves whenever a held match changes; a value kept from the held matches is good while it stays the same. */
  generation(db: Db): number;
  /**
   * Works out, in the background in short slices, the stored matches these items lack at this stamp, so the first
   * requests after a start find them stored. Leaves this copy's held matches alone. Resolves with how many it worked out.
   */
  warm(db: Db, stamp: string, raws: readonly R[]): Promise<number>;
}

export function heldMatches<R, M>(opts: { name: string; key: (raw: R) => string; matcher: (db: Db) => (raw: R) => M }): HeldMatches<R, M> {
  const stores = new WeakMap<Db, Store<R, M>>();
  /** A copy's first read loads what the other copies, and the process before the deploy, worked out. */
  const storeOf = (db: Db): Store<R, M> => {
    let s = stores.get(db);
    if (!s) {
      const now = Date.now();
      s = { stamp: "", byKey: new Map(), running: false, generation: 0, swept: now, rows: rowsOf(db, opts.name) };
      for (const r of s.rows.all()) s.byKey.set(r.key, { raw: JSON.parse(r.raw) as R, match: JSON.parse(r.match) as M, stamp: r.stamp, used: now });
      stores.set(db, s);
    }
    return s;
  };
  const put = (s: Store<R, M>, k: string, e: Entry<R, M>) => {
    s.byKey.set(k, e);
    s.generation++;
    s.rows.put(k, e.stamp, e.raw, e.match, Date.now());
  };
  /** The match another copy already worked out for this item at this stamp, if there is one. */
  const storedAt = (s: Store<R, M>, k: string, stamp: string): { match: M } | null => {
    const r = s.rows.one(k);
    return r && r.stamp === stamp ? { match: JSON.parse(r.match) as M } : null;
  };

  /** One pass over the held items whose stamp is not the store's; it goes round again for any that went stale meanwhile. */
  function refresh(db: Db, s: Store<R, M>): void {
    if (s.running) return;
    s.running = true;
    // The matcher reads its signals once; a new stamp builds a new one.
    let match: ((raw: R) => M) | null = null;
    let matchStamp = "";
    const stale = () => [...s.byKey].filter(([, e]) => e.stamp !== s.stamp && e.failed !== s.stamp);
    let todo = stale();
    let i = 0;
    const step: Step = () => {
      const until = performance.now() + SLICE_MS;
      const now = Date.now();
      while (performance.now() < until) {
        if (i >= todo.length) {
          todo = stale();
          i = 0;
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
        const stored = storedAt(s, k, stamp);
        if (stored) {
          // Another copy worked it out at this stamp: take it, without writing it back.
          s.byKey.set(k, { raw: e.raw, match: stored.match, stamp, used: e.used });
          s.generation++;
          continue;
        }
        try {
          if (!match || matchStamp !== stamp) {
            match = opts.matcher(db);
            matchStamp = stamp;
          }
          put(s, k, { raw: e.raw, match: match(e.raw), stamp, used: e.used });
        } catch (err) {
          // The held match stays, still marked as older, so a fresh read works it out; the pass tries again at the next stamp.
          log.error("library", "held match refresh failed", { matches: opts.name, err });
          s.byKey.set(k, { ...e, failed: stamp });
        }
      }
      scheduler()(step);
    };
    scheduler()(step);
  }

  function sweep(s: Store<R, M>, now: number): void {
    if (now - s.swept < SWEEP_MS) return;
    s.swept = now;
    for (const [k, e] of s.byKey) if (now - e.used > IDLE_DROP_MS) s.byKey.delete(k);
    s.rows.sweep(now - STORED_DROP_MS);
  }

  return {
    reader(db, stamp, { fresh = false } = {}) {
      const s = storeOf(db);
      sweep(s, Date.now());
      if (s.stamp !== stamp) {
        s.stamp = stamp;
        if (s.byKey.size) refresh(db, s);
      }
      let match: ((raw: R) => M) | null = null;
      let inline = 0;
      let inlineMs = 0;
      let logged = false;
      return (raw) => {
        const k = opts.key(raw);
        const now = Date.now();
        const held = s.byKey.get(k);
        if (held && (held.stamp === s.stamp || !(fresh === true || (fresh !== false && fresh(raw))))) {
          held.used = now;
          return held.match;
        }
        const stored = storedAt(s, k, s.stamp);
        if (stored) {
          s.byKey.set(k, { raw, match: stored.match, stamp: s.stamp, used: now });
          s.generation++;
          return stored.match;
        }
        const start = performance.now();
        match ??= opts.matcher(db);
        const m = match(raw);
        put(s, k, { raw, match: m, stamp: s.stamp, used: now });
        inline++;
        inlineMs += performance.now() - start;
        if (!logged && inlineMs >= SLOW_INLINE_MS) {
          // Once per read: a request that works many items out at once is what this module is here to prevent.
          logged = true;
          queueMicrotask(() => log.info("library", "held matches worked out in the request", { matches: opts.name, items: inline, ms: Math.round(inlineMs), held: s.byKey.size }));
        }
        return m;
      };
    },
    refreshNow(db, raws) {
      const s = storeOf(db);
      const match = opts.matcher(db);
      const now = Date.now();
      for (const raw of raws) put(s, opts.key(raw), { raw, match: match(raw), stamp: s.stamp, used: now });
    },
    generation(db) {
      return storeOf(db).generation;
    },
    warm(db, stamp, raws) {
      const rows = rowsOf(db, opts.name);
      let match: ((raw: R) => M) | null = null;
      let i = 0;
      let done = 0;
      return new Promise((resolve) => {
        const step: Step = () => {
          const until = performance.now() + SLICE_MS;
          while (performance.now() < until) {
            if (i >= raws.length) return resolve(done);
            const raw = raws[i++];
            const k = opts.key(raw);
            if (rows.one(k)?.stamp === stamp) continue;
            try {
              match ??= opts.matcher(db);
              rows.put(k, stamp, raw, match(raw), Date.now());
              done++;
            } catch (err) {
              // A request works this one out when it reads it.
              log.error("library", "held match warm-up failed", { matches: opts.name, err });
            }
          }
          scheduler()(step);
        };
        scheduler()(step);
      });
    },
  };
}
