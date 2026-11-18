import { afterEach, describe, expect, it, vi } from "vitest";
import { timed } from "./timed";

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
});
