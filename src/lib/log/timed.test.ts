import { afterEach, describe, expect, it, vi } from "vitest";
import { splits, timed } from "./timed";

describe("timed", () => {
  afterEach(() => vi.restoreAllMocks());

  it("returns the result and logs one line with its fields and how long it took", () => {
    const out = vi.spyOn(console, "log").mockImplementation(() => {});
    expect(timed("requirements", "list read", () => ({ rows: [1, 2, 3] }), (d) => ({ rows: d.rows.length }))).toEqual({ rows: [1, 2, 3] });
    expect(out).toHaveBeenCalledTimes(1);
    const text = String(out.mock.calls[0][0]);
    expect(text).toContain("list read");
    expect(text).toMatch(/"rows":3/);
    expect(text).toMatch(/"ms":\d+/);
  });

  it("times a promise until it settles and hands back what it resolves to", async () => {
    const out = vi.spyOn(console, "log").mockImplementation(() => {});
    const slow = () => new Promise<number[]>((resolve) => setTimeout(() => resolve([1, 2]), 30));
    await expect(timed("rfp", "acts read", slow, (a) => ({ acts: a.length }))).resolves.toEqual([1, 2]);
    expect(out).toHaveBeenCalledTimes(1);
    const text = String(out.mock.calls[0][0]);
    expect(text).toMatch(/"acts":2/);
    expect(Number(/"ms":(\d+)/.exec(text)![1])).toBeGreaterThanOrEqual(25);
  });

  it("logs nothing for a run faster than atLeast", () => {
    const out = vi.spyOn(console, "log").mockImplementation(() => {});
    expect(timed("shell", "state read", () => 7, undefined, 10_000)).toBe(7);
    expect(out).not.toHaveBeenCalled();
  });
});

describe("splits", () => {
  afterEach(() => vi.restoreAllMocks());

  it("logs each named part of a slow read on one line, and nothing for a fast one", () => {
    const out = vi.spyOn(console, "log").mockImplementation(() => {});
    let clock = 0;
    vi.spyOn(performance, "now").mockImplementation(() => clock);
    const t = splits();
    expect(t.part("inbox", () => ((clock += 300), 7))).toBe(7);
    t.part("fix", () => (clock += 5));
    t.part("fix", () => (clock += 5));
    t.log("shell", "state parts", { path: "/today" }, 250);
    expect(out).toHaveBeenCalledTimes(1);
    expect(String(out.mock.calls[0][0])).toMatch(/"parts":\{"inbox":300,"fix":10\}/);
    const fast = splits();
    fast.part("inbox", () => (clock += 1));
    fast.log("shell", "state parts", {}, 250);
    expect(out).toHaveBeenCalledTimes(1);
  });
});
