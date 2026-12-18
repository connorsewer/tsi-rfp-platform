import { describe, expect, it } from "vitest";
import { allSettledThenThrow, lanes } from "./concurrency";

const tick = (ms = 1) => new Promise((r) => setTimeout(r, ms));

describe("lanes", () => {
  it("runs at most its limit at once, in order, and puts a call marked ahead first in the wait", async () => {
    const shared = lanes(2);
    const order: string[] = [];
    let running = 0;
    let most = 0;
    const job = (name: string) => async () => {
      order.push(name);
      most = Math.max(most, ++running);
      await tick(5);
      running--;
      return name;
    };
    const done = await Promise.all([shared.run(job("a")), shared.run(job("b")), shared.run(job("c")), shared.run(job("d"), { ahead: true }), shared.run(job("e"), { ahead: true })]);
    expect(done).toEqual(["a", "b", "c", "d", "e"]);
    expect(most).toBe(2);
    // Calls marked ahead keep their own order among themselves.
    expect(order).toEqual(["a", "b", "d", "e", "c"]);
  });

  it("refuses every waiting call once stopped, and lets a running one finish", async () => {
    const shared = lanes(1);
    let finished = 0;
    const running = shared.run(async () => {
      await tick(5);
      finished++;
    });
    const waiting = shared.run(async () => finished++);
    shared.stop(new Error("spend"));
    await expect(waiting).rejects.toThrow("spend");
    await running;
    expect(finished).toBe(1);
    await expect(shared.run(async () => 1)).rejects.toThrow("spend");
  });
});

describe("allSettledThenThrow", () => {
  it("throws the first failure only after every promise settled", async () => {
    let late = false;
    await expect(allSettledThenThrow([Promise.reject(new Error("first")), tick(5).then(() => (late = true))])).rejects.toThrow("first");
    expect(late).toBe(true);
    await expect(allSettledThenThrow([Promise.resolve(1), Promise.resolve(2)])).resolves.toEqual([1, 2]);
  });
});
