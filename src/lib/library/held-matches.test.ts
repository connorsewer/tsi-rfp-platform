import { afterEach, describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import { heldMatches, setRefreshScheduler, type Step } from "./held-matches";

/**
 * APPROVE-STALL (23 Nov): one library change made the next page work out every Inbox match again, 7 to 10 s on live
 * with every request waiting. A request now reads the matches it holds; the held ones are worked out again in slices.
 */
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
    const held = heldMatches<string, string>({
      name: "test",
      key: (raw) => raw,
      matcher: () => (raw) => {
        if (library.fail) throw new Error("search failed");
        calls.push(raw);
        return `${raw}@${library.version}`;
      },
    });
    const steps: Step[] = [];
    restore = setRefreshScheduler((step) => steps.push(step));
    const drain = () => {
      while (steps.length) steps.shift()!();
    };
    return { db, library, calls, held, steps, drain };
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
});
