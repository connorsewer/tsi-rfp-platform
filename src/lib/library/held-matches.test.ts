import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import { forgetKept } from "@/lib/domain/kept-per-file";
import { clearHeldMatches, heldMatches, inSlices, setRefreshScheduler, type Step } from "./held-matches";

/** A library change never makes a request work every held match out again: it reads them, and a pass catches up in slices. */
describe("heldMatches", () => {
  let restore: ((step: Step) => void) | null = null;
  afterEach(() => {
    if (restore) setRefreshScheduler(restore);
    restore = null;
  });

  /** A matcher that counts its calls and answers with the library's version, so a stale match can be told apart. */
  function setup() {
    const db = openDb(":memory:");
    const library = { version: 1, fail: false };
    const calls: string[] = [];
    let matchers = 0;
    const held = heldMatches<string, string>({
      name: "test",
      version: 1,
      key: (raw) => raw,
      stamp: () => `v${library.version}`,
      matcher: () => {
        // The matcher reads its signals once, when it is built.
        const signals = library.version;
        matchers++;
        return (raw) => {
          if (library.fail) throw new Error("search failed");
          calls.push(raw);
          return `${raw}@${signals}`;
        };
      },
    });
    const steps: Step[] = [];
    restore = setRefreshScheduler((step) => steps.push(step));
    const drain = () => {
      while (steps.length) steps.shift()!();
    };
    return { db, library, calls, held, steps, drain, matchers: () => matchers };
  }

  it("a library change never works the held matches out inside the request; the pass does, and a new item is matched at once", () => {
    const { db, library, calls, held, steps, drain } = setup();
    const items = Array.from({ length: 200 }, (_, i) => `answer ${i}`);
    const first = held.reader(db);
    expect(items.map(first)[0]).toBe("answer 0@1");
    expect(calls).toHaveLength(200);

    // An approval reaches the library.
    library.version = 2;
    calls.length = 0;
    const next = held.reader(db);
    expect(items.map(next)[5]).toBe("answer 5@1");
    expect(next("answer new")).toBe("answer new@2");
    expect(calls).toEqual(["answer new"]);
    expect(steps.length).toBe(1);

    drain();
    expect(calls).toHaveLength(201);
    expect(items.map(held.reader(db))[5]).toBe("answer 5@2");
    // Nothing left to do: the same stamp starts no pass.
    expect(steps).toHaveLength(0);
  });

  it("a change during a pass goes round again, and one that fails keeps the held match", () => {
    const { db, library, held, steps, drain } = setup();
    const read = held.reader(db);
    read("a");
    read("b");
    library.version = 2;
    held.reader(db);
    library.version = 3;
    held.reader(db);
    // One pass at a time.
    expect(steps).toHaveLength(1);
    drain();
    expect(held.reader(db)("a")).toBe("a@3");

    library.version = 4;
    library.fail = true;
    held.reader(db);
    drain();
    expect(held.reader(db)("b")).toBe("b@3");
  });

  it("an Undo brings an earlier stamp back, and no match from in between reads as current", () => {
    const { db, library, held, steps, drain } = setup();
    held.reader(db)("a");
    library.version = 2;
    held.reader(db);
    // An entry is added before the pass gets to the match, and only then does the pass work it out.
    library.version = 3;
    steps.shift()!();
    // The Undo: the library, and so its stamp, is as it was.
    library.version = 2;
    expect(held.reader(db, { fresh: true })("a")).toBe("a@2");
    drain();
    expect(held.reader(db)("a")).toBe("a@2");
  });

  it("works named items out again now, for a caller that changed what they read", async () => {
    const { db, library, held, drain } = setup();
    held.reader(db)("a");
    library.version = 2;
    const done = held.refreshNow(db, ["a"]);
    drain();
    await done;
    expect(held.reader(db)("a")).toBe("a@2");
  });

  it("work a person asked for lets waiting requests in after each slice's time, however long one item takes", async () => {
    const steps: Step[] = [];
    const was = setRefreshScheduler((step) => void steps.push(step));
    const done: number[] = [];
    const all = inSlices([1, 2, 3, 4], () => (n) => {
      for (const until = performance.now() + 20; performance.now() < until; );
      done.push(n);
    });
    let slices = 0;
    for (let step = steps.shift(); step; step = steps.shift(), slices++) step();
    await all;
    setRefreshScheduler(was);
    expect(done).toEqual([1, 2, 3, 4]);
    expect(slices).toBe(4);
  });

  it("a fresh read works a match from an older stamp out at once, also after the pass failed on it", () => {
    const { db, library, held, drain } = setup();
    held.reader(db)("a");
    library.version = 2;
    library.fail = true;
    held.reader(db);
    drain();
    library.fail = false;
    // The pass failed, so the page keeps the older match, and the carry asks for it fresh.
    expect(held.reader(db)("a")).toBe("a@1");
    expect(held.reader(db, { fresh: true })("a")).toBe("a@2");
  });

  it("a stamp that moves in the middle of a pass builds a new matcher for the items left", () => {
    const { db, library, held, steps, matchers } = setup();
    const read = held.reader(db);
    read("a");
    read("b");
    library.version = 2;
    held.reader(db);
    // The first slice runs only part of the list: hold the clock so it stops after one item.
    const real = performance.now.bind(performance);
    let calls = 0;
    performance.now = () => (calls++ < 2 ? real() : Number.POSITIVE_INFINITY);
    try {
      steps.shift()!();
    } finally {
      performance.now = real;
    }
    library.version = 3;
    held.reader(db);
    const before = matchers();
    while (steps.length) steps.shift()!();
    expect(matchers()).toBeGreaterThan(before);
    expect(held.reader(db)("a")).toBe("a@3");
    expect(held.reader(db)("b")).toBe("b@3");
  });

  it("its generation moves when the pass works a match out, so a count kept from the matches reads them again", () => {
    const { db, library, held, drain } = setup();
    held.reader(db)("a");
    const g = held.generation(db);
    library.version = 2;
    held.reader(db);
    expect(held.generation(db)).toBe(g);
    drain();
    expect(held.generation(db)).toBeGreaterThan(g);
  });

  it("its generation stays when the pass finds the matches it already held, so a count kept from them is not read again", () => {
    const db = openDb(":memory:");
    let stamp = "v1";
    const held = heldMatches<string, { entry: string }>({ name: "same", version: 1, key: (raw) => raw, stamp: () => stamp, matcher: () => (raw) => ({ entry: raw === "a" ? stamp : "other" }) });
    const steps: Step[] = [];
    restore = setRefreshScheduler((step) => steps.push(step));
    const drain = () => {
      while (steps.length) steps.shift()!();
    };
    ["b", "c", "d"].forEach(held.reader(db));
    const g = held.generation(db);
    stamp = "v2";
    held.reader(db);
    drain();
    expect(held.generation(db)).toBe(g);
    // One match that did change is told.
    held.reader(db)("a");
    const with_a = held.generation(db);
    stamp = "v3";
    held.reader(db);
    drain();
    expect(held.generation(db)).toBe(with_a + 1);
  });

  it("outside the server a pass runs to its end at once, in a loop, so scripts and evals read the same every run", () => {
    const db = openDb(":memory:");
    let version = 1;
    const held = heldMatches<string, string>({ name: "test", version: 1, key: (raw) => raw, stamp: () => `v${version}`, matcher: () => (raw) => `${raw}@${version}` });
    const items = Array.from({ length: 5000 }, (_, i) => `answer ${i}`);
    items.forEach(held.reader(db));
    version = 2;
    const read = held.reader(db);
    expect(items.map(read).every((m) => m.endsWith("@2"))).toBe(true);
  });

  it("pages and API routes, each with its own connection, share one set of matches and one pass", () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "held-")), "t.sqlite");
    const [pages, routes] = [openDb(file), openDb(file)];
    const { library, calls, held, drain } = setup();
    held.reader(pages)("a");
    library.version = 2;
    calls.length = 0;
    held.reader(pages);
    held.reader(routes);
    drain();
    expect(calls).toEqual(["a"]);
    expect(held.generation(routes)).toBe(held.generation(pages));
  });

  it("stores through the connection that asks, so a read inside its open change never waits on the other one", () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "held-")), "t.sqlite");
    const [pages, routes] = [openDb(file), openDb(file)];
    pages.$client.pragma("busy_timeout = 0");
    const { held } = setup();
    held.reader(pages)("a");
    routes.$client.exec("BEGIN IMMEDIATE");
    held.reader(routes)("b");
    routes.$client.exec("COMMIT");
    expect(pages.$client.prepare("SELECT count(*) AS n FROM held_matches").get()).toEqual({ n: 2 });
  });

  it("the next process reads the stored matches and works none out", () => {
    const { db, calls, held } = setup();
    const items = Array.from({ length: 50 }, (_, i) => `answer ${i}`);
    items.forEach(held.reader(db));
    expect(calls).toHaveLength(50);
    let other = 0;
    forgetKept(db);
    const copy = heldMatches<string, string>({ name: "test", version: 1, key: (raw) => raw, stamp: () => "v1", matcher: () => (raw) => `${raw}@other${++other}` });
    expect(items.map(copy.reader(db))[7]).toBe("answer 7@1");
    expect(other).toBe(0);
    // A different name keeps its own rows.
    const elsewhere = heldMatches<string, string>({ name: "test-other", version: 1, key: (raw) => raw, stamp: () => "v1", matcher: () => (raw) => `${raw}@x` });
    expect(elsewhere.reader(db)("answer 7")).toBe("answer 7@x");
  });

  it("a pass takes the match the warm-up already stored at the new stamp", async () => {
    const { db, library, calls, held, drain } = setup();
    held.reader(db)("a");
    library.version = 2;
    const warmed = held.warm(db, ["a"]);
    drain();
    await warmed;
    calls.length = 0;
    held.reader(db);
    drain();
    expect(calls).toEqual([]);
    expect(held.reader(db)("a")).toBe("a@2");
  });

  it("warm-up stores the matches the items lack at the stamp, in slices, and leaves stored ones alone", async () => {
    const { db, calls, held, steps } = setup();
    held.reader(db)("a");
    calls.length = 0;
    const warmed = held.warm(db, ["a", "b", "c"]);
    expect(calls).toEqual([]);
    while (steps.length) steps.shift()!();
    expect(await warmed).toBe(2);
    expect(calls).toEqual(["b", "c"]);
    let other = 0;
    forgetKept(db);
    const copy = heldMatches<string, string>({ name: "test", version: 1, key: (raw) => raw, stamp: () => "v1", matcher: () => (raw) => `${raw}@other${++other}` });
    expect(["a", "b", "c"].map(copy.reader(db))).toEqual(["a@1", "b@1", "c@1"]);
    expect(other).toBe(0);
  });

  it("a process that holds nothing reads an older stored match as it is, and the pass works it out again", () => {
    const { db, library, calls, held, steps, drain } = setup();
    held.reader(db)("a");
    library.version = 2;
    calls.length = 0;
    forgetKept(db);
    const copy = heldMatches<string, string>({ name: "test", version: 1, key: (raw) => raw, stamp: () => `v${library.version}`, matcher: () => (raw) => `${raw}@copy${library.version}` });
    // Idle for an hour, then the library changes: the page still gets an answer without working it out.
    expect(copy.reader(db)("a")).toBe("a@1");
    expect(steps.length).toBeGreaterThan(0);
    drain();
    expect(copy.reader(db)("a")).toBe("a@copy2");
    // A fresh read never takes the older one.
    expect(heldMatches<string, string>({ name: "test", version: 1, key: (raw) => raw, stamp: () => "v3", matcher: () => (raw) => `${raw}@fresh` }).reader(db, { fresh: true })("a")).toBe("a@fresh");
    expect(calls).toEqual([]);
  });

  it("a new version never reads an older version's rows, and erasing clears every row", () => {
    const { db, held } = setup();
    held.reader(db)("a");
    const next = heldMatches<string, string>({ name: "test", version: 2, key: (raw) => raw, stamp: () => "v1", matcher: () => (raw) => `${raw}@new code` });
    expect(next.reader(db)("a")).toBe("a@new code");
    const count = () => (db.$client.prepare("SELECT count(*) AS n FROM held_matches").get() as { n: number }).n;
    expect(count()).toBe(2);
    clearHeldMatches(db);
    expect(count()).toBe(0);
  });
});
