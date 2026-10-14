import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import { memoryStore, sqliteStore, type CounterStore, type Window } from "./request-guard";

const stores: [string, () => CounterStore][] = [
  ["memory", () => memoryStore(new Map<string, Window>(), 10_000)],
  ["sqlite", () => sqliteStore(openDb(":memory:").$client)],
];

describe.each(stores)("CounterStore: %s", (_name, make) => {
  it("counts hits in one window and opens a new one once it has passed", () => {
    const s = make();
    expect(s.hit("posts", "a", 1000, 0)).toEqual({ count: 1, resetAt: 1000 });
    expect(s.hit("posts", "a", 1000, 400)).toEqual({ count: 2, resetAt: 1000 });
    expect(s.peek("posts", "a", 1000, 999)).toEqual({ count: 2, resetAt: 1000 });
    expect(s.peek("posts", "a", 1000, 1000)).toBeUndefined();
    expect(s.hit("posts", "a", 1000, 1000)).toEqual({ count: 1, resetAt: 2000 });
  });

  it("keeps keys apart and forgets one on reset", () => {
    const s = make();
    s.hit("posts", "a", 1000, 0);
    s.hit("posts", "b", 1000, 0);
    s.reset("posts", "a");
    expect(s.peek("posts", "a", 1000, 1)).toBeUndefined();
    expect(s.peek("posts", "b", 1000, 1)?.count).toBe(1);
  });

  it("never drops an open window when it prunes", () => {
    const s = make();
    s.hit("posts", "a", 1000, 0);
    s.hit("posts", "b", 1000, 900);
    s.prune("posts", 1000, 1500);
    expect(s.peek("posts", "b", 1000, 1500)?.count).toBe(1);
    expect(s.peek("posts", "a", 1000, 1500)).toBeUndefined();
  });
});

describe("memoryStore", () => {
  it("can't be grown without bound by made-up addresses", () => {
    const hits = new Map<string, Window>();
    const s = memoryStore(hits, 100);
    for (let i = 0; i < 1000; i++) s.hit("", `10.0.${i}`, 60_000, 0);
    expect(hits.size).toBeLessThanOrEqual(100);
  });
});
