import { afterEach, describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import { heldMatches, setRefreshScheduler, type Step } from "./held-matches";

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
      key: (raw) => raw,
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
    const first = held.reader(db, "v1");
    expect(items.map(first)[0]).toBe("answer 0@1");
    expect(calls).toHaveLength(200);

    // An approval reaches the library.
    library.version = 2;
    calls.length = 0;
    const next = held.reader(db, "v2");
    expect(items.map(next)[5]).toBe("answer 5@1");
    expect(next("answer new")).toBe("answer new@2");
    expect(calls).toEqual(["answer new"]);
    expect(steps.length).toBe(1);

    drain();
    expect(calls).toHaveLength(201);
    expect(items.map(held.reader(db, "v2"))[5]).toBe("answer 5@2");
    // Nothing left to do: the same stamp starts no pass.
    expect(steps).toHaveLength(0);
  });

  it("a change during a pass goes round again, and one that fails keeps the held match", () => {
    const { db, library, held, steps, drain } = setup();
    const read = held.reader(db, "v1");
    read("a");
    read("b");
    library.version = 2;
    held.reader(db, "v2");
    library.version = 3;
    held.reader(db, "v3");
    // One pass at a time.
    expect(steps).toHaveLength(1);
    drain();
    expect(held.reader(db, "v3")("a")).toBe("a@3");

    library.version = 4;
    library.fail = true;
    held.reader(db, "v4");
    drain();
    expect(held.reader(db, "v4")("b")).toBe("b@3");
  });

  it("works named items out again now, for a caller that changed what they read", () => {
    const { db, library, held } = setup();
    held.reader(db, "v1")("a");
    library.version = 2;
    held.refreshNow(db, ["a"]);
    expect(held.reader(db, "v1")("a")).toBe("a@2");
  });

  it("a fresh read works a match from an older stamp out at once, also after the pass failed on it", () => {
    const { db, library, held, drain } = setup();
    held.reader(db, "v1")("a");
    library.version = 2;
    library.fail = true;
    held.reader(db, "v2");
    drain();
    library.fail = false;
    // The pass failed, so the page keeps the older match, and the carry asks for it fresh.
    expect(held.reader(db, "v2")("a")).toBe("a@1");
    expect(held.reader(db, "v2", { fresh: true })("a")).toBe("a@2");
  });

  it("a stamp that moves in the middle of a pass builds a new matcher for the items left", () => {
    const { db, library, held, steps, matchers } = setup();
    const read = held.reader(db, "v1");
    read("a");
    read("b");
    library.version = 2;
    held.reader(db, "v2");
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
    held.reader(db, "v3");
    const before = matchers();
    while (steps.length) steps.shift()!();
    expect(matchers()).toBeGreaterThan(before);
    expect(held.reader(db, "v3")("a")).toBe("a@3");
    expect(held.reader(db, "v3")("b")).toBe("b@3");
  });

  it("its generation moves when the pass works a match out, so a count kept from the matches reads them again", () => {
    const { db, library, held, drain } = setup();
    held.reader(db, "v1")("a");
    const g = held.generation(db);
    library.version = 2;
    held.reader(db, "v2");
    expect(held.generation(db)).toBe(g);
    drain();
    expect(held.generation(db)).toBeGreaterThan(g);
  });

  it("outside the server a pass runs to its end at once, in a loop, so scripts and evals read the same every run", () => {
    const db = openDb(":memory:");
    let version = 1;
    const held = heldMatches<string, string>({ name: "test", key: (raw) => raw, matcher: () => (raw) => `${raw}@${version}` });
    const items = Array.from({ length: 5000 }, (_, i) => `answer ${i}`);
    items.forEach(held.reader(db, "v1"));
    version = 2;
    const read = held.reader(db, "v2");
    expect(items.map(read).every((m) => m.endsWith("@2"))).toBe(true);
  });
});
