import { describe, expect, it, vi } from "vitest";
import { turnMemo } from "./view";

// What several reads in one turn share is worked out once, and a failed read isn't kept.

describe("A turn's memo", () => {
  it("works a key out once, however many pages wait on it", async () => {
    const memo = turnMemo();
    const make = vi.fn(async () => ({ fill: 3 }));
    const [a, b] = await Promise.all([memo("proposal:r1", make), memo("proposal:r1", make)]);
    expect(a).toBe(b);
    expect(make).toHaveBeenCalledTimes(1);
    expect(memo("other", () => 1)).toBe(1);
  });

  it("tries a read again after it failed, rather than keeping the failure for the rest of the turn", async () => {
    const memo = turnMemo();
    const make = vi.fn().mockRejectedValueOnce(new Error("The template is busy.")).mockResolvedValueOnce({ fill: 2 });
    await expect(memo("proposal:r1", make)).rejects.toThrow("The template is busy.");
    await expect(memo("proposal:r1", make)).resolves.toEqual({ fill: 2 });
    await expect(memo("proposal:r1", make)).resolves.toEqual({ fill: 2 });
    expect(make).toHaveBeenCalledTimes(2);

    const sync = vi.fn<() => number>().mockImplementationOnce(() => { throw new Error("No such RFP."); }).mockReturnValueOnce(7);
    expect(() => memo("rfp", sync)).toThrow("No such RFP.");
    expect(memo("rfp", sync)).toBe(7);
  });

  it("forgets what it kept when an act clears it, so a read after the act sees it", () => {
    const memo = turnMemo();
    let n = 0;
    expect(memo("acts", () => ++n)).toBe(1);
    expect(memo("acts", () => ++n)).toBe(1);
    memo.clear();
    expect(memo("acts", () => ++n)).toBe(2);
  });
});
