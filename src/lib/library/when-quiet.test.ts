import { describe, expect, it } from "vitest";
import { whenQuiet } from "./when-quiet";

/** Work nobody waits for never takes the server's one thread from a page being made. */
describe("whenQuiet", () => {
  it("holds the work while the server is busy, though the busy work lets others in between, and does it after", async () => {
    let ran = false;
    let ranWhileBusy = false;
    await new Promise<void>((resolve) => {
      const until = performance.now() + 400;
      // A page is made in many short pieces, each letting the event loop turn.
      const piece = () => {
        const end = performance.now() + 5;
        while (performance.now() < end);
        if (performance.now() < until) return void setImmediate(piece);
        ranWhileBusy = ran;
        resolve();
      };
      piece();
      whenQuiet(() => void (ran = true));
    });
    expect(ranWhileBusy).toBe(false);
    await expect.poll(() => ran, { timeout: 5_000 }).toBe(true);
  });
});
