import { describe, expect, it, vi } from "vitest";
import { withinLimit } from "./within-limit";

describe("withinLimit (D-344)", () => {
  it("gives what the work gives when it finishes in time", async () => {
    await expect(withinLimit(async () => "picture", 1000)).resolves.toBe("picture");
  });

  it("gives null when the work never finishes, as a picture code load that hangs", async () => {
    vi.useFakeTimers();
    const out = withinLimit(() => new Promise<string>(() => {}), 8000);
    vi.advanceTimersByTime(8000);
    await expect(out).resolves.toBeNull();
    vi.useRealTimers();
  });

  it("gives null when the work fails, never throws", async () => {
    await expect(withinLimit(async () => Promise.reject(new Error("chunk failed")), 1000)).resolves.toBeNull();
  });
});
