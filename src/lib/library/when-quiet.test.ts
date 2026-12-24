import { describe, expect, it } from "vitest";
import { whenQuiet } from "./when-quiet";

/** Keeps the thread busy as a page being made does: in many short pieces, each letting the event loop turn. */
function busyUntil(done: () => boolean): Promise<void> {
  return new Promise((resolve) => {
    const piece = () => {
      const end = performance.now() + 5;
      while (performance.now() < end);
      if (done()) resolve();
      else setImmediate(piece);
    };
    piece();
  });
}

/** Work nobody waits for never takes the server's one thread from a page being made. */
describe("whenQuiet", () => {
  it("holds the work while the server is busy, though the busy work lets others in between, and does it after", async () => {
    let ran = false;
    const until = performance.now() + 400;
    const busy = busyUntil(() => performance.now() >= until);
    whenQuiet(() => void (ran = true));
    await busy;
    expect(ran).toBe(false);
    await expect.poll(() => ran, { timeout: 5_000 }).toBe(true);
  });

  it("does the work in the end on a server that never rests", async () => {
    let ran = false;
    whenQuiet(() => void (ran = true), 200);
    await busyUntil(() => ran);
    expect(ran).toBe(true);
  });
});
