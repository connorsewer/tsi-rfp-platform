import type { Db } from "@/lib/domain/db";
import { keptPerFile } from "@/lib/domain/kept-per-file";
import { log } from "@/lib/log/logger";
import { DAY_MS } from "@/lib/time/day";
import { rawClient } from "@/lib/retrieve/fts";
import { whenQuiet } from "./when-quiet";

/**
 * A match that is slow to work out (a library search per item) is kept per item, and a change to what it was matched
 * against never works every item out again inside a request. A page reads the match it holds; one pass in the
 * background works the held ones out again in short slices, when the server is quiet, so no page waits for it. An item
 * nobody held yet is worked out at once, so a new item is never without a match. A caller that acts on a match
 * without a person looking (the carry into the library, a paid read) asks for it fresh.
 *
 * The matches are kept in the database (`held_matches`) as well as in memory. Pages, API routes and instrumentation
 * share the memory (`keptPerFile`), and a deploy starts a new process; with memory alone, its first request worked
 * out every item again (live, 23 Nov: about 1,500 Inbox candidates, 27 to 35 s, with every other request waiting).
 * An item not in memory is read from its stored row: at the current stamp it is taken as it is, and at an older one
 * it is held as older and the pass works it out again. Only the key, the
 * stamp and the match are stored, never the item, so nothing a person erases stays behind in it; erasing and deleting
 * clear the table (`clearHeldMatches`). A match must be plain JSON, and `version` moves whenever the matcher or the
 * match's shape changes, so a deploy never reads rows the code before it worked out.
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

let schedule: ((step: Step) => void) | null = null;
const inServer = (how: (step: Step) => void): ((step: Step) => void) => schedule ?? (process.env.NEXT_RUNTIME === "nodejs" ? how : runNow);
/** The next slice of work a person waits for: after the waiting requests. Outside the server, at once. */
const scheduler = () => inServer((step) => void setImmediate(step));
/** The next slice of work nobody waits for: once the server is quiet. Outside the server, at once. */
const background = () => inServer((step) => whenQuiet(step));

/** Tests hold the slices to read what a request sees before the pass. Returns the scheduler it replaced. */
export function setRefreshScheduler(next: (step: Step) => void): (step: Step) => void {
  const was = scheduler();
  schedule = next;
  return was;
}

/**
 * Works through every item, yielding to waiting requests after each slice's time as a pass does, so a long piece of
 * work a person asked for (a bulk Add's fresh matches) keeps the server answering. Slices are by time, because one
 * match can take 5 ms or 100. `begin` runs at the start of each slice, since the library may change between two.
 */
export function inSlices<T>(items: readonly T[], begin: () => (item: T) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    let i = 0;
    const step: Step = () => {
      try {
        const until = performance.now() + SLICE_MS;
        const each = begin();
        do each(items[i++]);
        while (i < items.length && performance.now() < until);
      } catch (e) {
        return reject(e);
      }
      if (i >= items.length) resolve();
      else scheduler()(step);
    };
    if (!items.length) resolve();
    else scheduler()(step);
  });
}

/** One slice of a pass: short enough that a request waits at most this long for it. */
const SLICE_MS = 15;
/** An item nobody read for this long is no longer kept in memory (a candidate decided, an answer replaced). */
const IDLE_DROP_MS = 60 * 60_000;
/** How often a read sweeps out the items nobody reads any more. */
const SWEEP_MS = 5 * 60_000;
/** A stored row from an older stamp that nobody worked out again for this long is deleted. */
const STORED_DROP_MS = 14 * DAY_MS;
/** Matches worked out inside one read for at least this long are logged, with how many. */
const SLOW_INLINE_MS = 200;

/** Every stored match goes: erasing a person or deleting an RFP or entry clears them, inside its own transaction. */
export function clearHeldMatches(db: Db): void {
  // rawClient: inside a transaction (an Undo that erases an added entry) the handle has no $client of its own.
  rawClient(db).prepare("DELETE FROM held_matches").run();
}

interface Row {
  stamp: string;
  match: string;
}

/** The rows behind one held-matches name, read and written through the connection's own client. */
function rowsOf(db: Db, base: string, name: string) {
  const c = rawClient(db);
  const one = c.prepare("SELECT stamp, match FROM held_matches WHERE name = ? AND key = ?");
  const upsert = c.prepare(
    "INSERT INTO held_matches (name, key, stamp, match, put_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (name, key) DO UPDATE SET stamp = excluded.stamp, match = excluded.match, put_at = excluded.put_at",
  );
  // Rows from an older stamp nobody worked out again for a while, and every row an older version wrote.
  const sweep = c.prepare("DELETE FROM held_matches WHERE (name = ? AND stamp != ? AND put_at < ?) OR (name GLOB ? AND name != ?)");
  const writeAll = c.transaction((puts: Array<[string, string, string]>, at: number) => {
    for (const [key, stamp, match] of puts) upsert.run(name, key, stamp, match, at);
  });
  /** A failed store read or write never fails a read: the match is still worked out, and held in memory. */
  const safely = <T>(what: string, f: () => T, otherwise: T): T => {
    try {
      return f();
    } catch (err) {
      log.error("library", "held matches store failed", { matches: name, what, err });
      return otherwise;
    }
  };
  return {
    one: (key: string) => safely("read", () => one.get(name, key) as Row | undefined, undefined),
    /** One transaction for many rows: a cold page writes once, not once per item. */
    putAll: (puts: Array<[string, string, string]>) => void safely("write", () => writeAll(puts, Date.now()), null),
    sweep: (stamp: string, before: number) => void safely("sweep", () => sweep.run(name, stamp, before, `${base}@*`, name), null),
  };
}

/** In the server, rows are written after the waiting requests; elsewhere at once, so a script's next read finds them. */
const writeLater = (write: () => void): void => {
  if (process.env.NEXT_RUNTIME === "nodejs") setImmediate(write);
  else write();
};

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
  /** Moves each time a held match turns out different, so a count kept from the held matches knows to read them again. */
  generation: number;
  swept: number;
  /** Rows waiting to be written, by key. */
  pending: Map<string, [string, string]>;
}

export interface HeldMatches<R, M> {
  /**
   * Each item's match as held or stored, and at once for an item nobody worked out. A stamp that moved starts a pass in
   * the background. With `fresh` (every item, or the items it names), a match from an older stamp is worked out again
   * at once instead.
   */
  reader(db: Db, opts?: { fresh?: boolean | ((raw: R) => boolean) }): (raw: R) => M;
  /** Works these items out again, in slices, for a caller that just changed what their matches read. */
  refreshNow(db: Db, raws: readonly R[]): Promise<void>;
  /** Moves whenever a held match changes; a value kept from the held matches is good while it stays the same. */
  generation(db: Db): number;
  /**
   * Works out, in the background in short slices, the stored matches these items lack at the current stamp, so the
   * first requests after a start find them stored. Stops if the stamp moves. Resolves with how many it worked out.
   */
  warm(db: Db, raws: readonly R[]): Promise<number>;
}

export function heldMatches<R, M>(opts: { name: string; version: number; key: (raw: R) => string; stamp: (db: Db) => string; matcher: (db: Db) => (raw: R) => M }): HeldMatches<R, M> {
  const name = `${opts.name}@${opts.version}`;
  const storeOf = (db: Db): Store<R, M> =>
    keptPerFile(db, `held_matches|${name}`, (): Store<R, M> => ({ stamp: "", byKey: new Map(), running: false, generation: 0, swept: Date.now(), pending: new Map() }));
  /** Through the connection of the caller: another one would wait on a change the caller has open. */
  const statements = new WeakMap<ReturnType<typeof rawClient>, ReturnType<typeof rowsOf>>();
  const rows = (db: Db) => {
    let r = statements.get(rawClient(db));
    if (!r) statements.set(rawClient(db), (r = rowsOf(db, opts.name, name)));
    return r;
  };
  const flush = (db: Db, s: Store<R, M>) => {
    const puts = [...s.pending].map(([k, [stamp, match]]): [string, string, string] => [k, stamp, match]);
    s.pending.clear();
    if (puts.length) rows(db).putAll(puts);
  };
  /** Holds a match worked out here, and stores it once the current work is done. */
  const put = (db: Db, s: Store<R, M>, k: string, e: Entry<R, M>) => {
    take(s, k, e);
    const first = s.pending.size === 0;
    s.pending.set(k, [e.stamp, JSON.stringify(e.match)]);
    if (first) writeLater(() => flush(db, s));
  };
  /** Holds a match read from its stored row, without writing it back. */
  const take = (s: Store<R, M>, k: string, e: Entry<R, M>) => {
    const was = s.byKey.get(k);
    s.byKey.set(k, e);
    if (!was || JSON.stringify(was.match) !== JSON.stringify(e.match)) s.generation++;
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
      // Read in the slice that works the matches out: an Undo brings an earlier stamp back, and a match made in between must not carry it.
      s.stamp = opts.stamp(db);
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
        const stored = rows(db).one(k);
        if (stored?.stamp === stamp) {
          // The warm-up or an earlier process worked it out at this stamp.
          take(s, k, { raw: e.raw, match: JSON.parse(stored.match) as M, stamp, used: e.used });
          continue;
        }
        try {
          if (!match || matchStamp !== stamp) {
            match = opts.matcher(db);
            matchStamp = stamp;
          }
          put(db, s, k, { raw: e.raw, match: match(e.raw), stamp, used: e.used });
        } catch (err) {
          // The held match stays, still marked as older, so a fresh read works it out; the pass tries again at the next stamp.
          log.error("library", "held match refresh failed", { matches: name, err });
          s.byKey.set(k, { ...e, failed: stamp });
        }
      }
      background()(step);
    };
    background()(step);
  }

  function sweep(db: Db, s: Store<R, M>, now: number): void {
    if (now - s.swept < SWEEP_MS) return;
    s.swept = now;
    for (const [k, e] of s.byKey) if (now - e.used > IDLE_DROP_MS) s.byKey.delete(k);
    rows(db).sweep(s.stamp, now - STORED_DROP_MS);
  }

  return {
    reader(db, { fresh = false } = {}) {
      const s = storeOf(db);
      const stamp = opts.stamp(db);
      if (s.stamp !== stamp) {
        s.stamp = stamp;
        if (s.byKey.size) refresh(db, s);
      }
      sweep(db, s, Date.now());
      let match: ((raw: R) => M) | null = null;
      let inline = 0;
      let inlineMs = 0;
      let logged = false;
      return (raw) => {
        const k = opts.key(raw);
        const now = Date.now();
        const isFresh = fresh === true || (fresh !== false && fresh(raw));
        const held = s.byKey.get(k);
        if (held && (held.stamp === s.stamp || !isFresh)) {
          held.used = now;
          return held.match;
        }
        const stored = rows(db).one(k);
        if (stored && (stored.stamp === s.stamp || !isFresh)) {
          const m = JSON.parse(stored.match) as M;
          take(s, k, { raw, match: m, stamp: stored.stamp, used: now });
          // An older stored match is read as it is, and the pass works it out again.
          if (stored.stamp !== s.stamp) refresh(db, s);
          return m;
        }
        const start = performance.now();
        match ??= opts.matcher(db);
        const m = match(raw);
        put(db, s, k, { raw, match: m, stamp: s.stamp, used: now });
        inline++;
        inlineMs += performance.now() - start;
        if (!logged && inlineMs >= SLOW_INLINE_MS) {
          // Once per read, with the counts as they stand when the read's work is done.
          logged = true;
          queueMicrotask(() => log.info("library", "held matches worked out in the request", { matches: name, items: inline, ms: Math.round(inlineMs), held: s.byKey.size }));
        }
        return m;
      };
    },
    refreshNow(db, raws) {
      const s = storeOf(db);
      return inSlices(raws, () => {
        const match = opts.matcher(db);
        const stamp = opts.stamp(db);
        const now = Date.now();
        return (raw) => put(db, s, opts.key(raw), { raw, match: match(raw), stamp, used: now });
      });
    },
    generation(db) {
      return storeOf(db).generation;
    },
    warm(db, raws) {
      const s = storeOf(db);
      const stamp = opts.stamp(db);
      let match: ((raw: R) => M) | null = null;
      let i = 0;
      let done = 0;
      let failed = 0;
      return new Promise((resolve) => {
        const end = () => {
          flush(db, s);
          if (failed) log.error("library", "held match warm-up failed for some items", { matches: name, failed });
          resolve(done);
        };
        const step: Step = () => {
          // The library moved: the pass and the requests work out the rest at the new stamp.
          if (opts.stamp(db) !== stamp) return end();
          const until = performance.now() + SLICE_MS;
          while (performance.now() < until) {
            if (i >= raws.length) return end();
            const raw = raws[i++];
            const k = opts.key(raw);
            if (rows(db).one(k)?.stamp === stamp || s.pending.has(k)) continue;
            try {
              match ??= opts.matcher(db);
              s.pending.set(k, [stamp, JSON.stringify(match(raw))]);
              done++;
            } catch {
              // A request works this one out when it reads it.
              failed++;
            }
          }
          flush(db, s);
          background()(step);
        };
        background()(step);
      });
    },
  };
}
