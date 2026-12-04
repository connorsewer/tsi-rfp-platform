import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { HeldQueue, type HeldAct, type Result, type Timers } from "./held-queue";

/**
 * The held Undo queue driven by generated sequences of what a person and the browser do: hold an act, press Undo, press
 * something that writes, let time pass, and let a write's answer come back. The queue runs on a clock the test moves.
 */

const MS = 6_000;

class Clock implements Timers {
  now = 0;
  private due: Array<{ at: number; run: () => void; id: number }> = [];
  private next = 0;
  set = (run: () => void, ms: number) => {
    const id = this.next++;
    this.due.push({ at: this.now + ms, run, id });
    return id;
  };
  clear = (id: unknown) => {
    this.due = this.due.filter((d) => d.id !== id);
  };
  advance(ms: number) {
    const until = this.now + ms;
    for (;;) {
      const d = this.due.filter((x) => x.at <= until).sort((a, b) => a.at - b.at || a.id - b.id)[0];
      if (!d) break;
      this.due = this.due.filter((x) => x !== d);
      this.now = d.at;
      d.run();
    }
    this.now = until;
  }
}

interface Act extends HeldAct {
  n: number;
  heldAt: number;
  writtenAt?: number;
}

type Step = { do: "hold"; key: string } | { do: "undo"; key: string } | { do: "press" } | { do: "wait"; ms: number } | { do: "answer" };

const step: fc.Arbitrary<Step> = fc.oneof(
  fc.record({ do: fc.constant("hold" as const), key: fc.constantFrom("a", "b", "c") }),
  fc.record({ do: fc.constant("undo" as const), key: fc.constantFrom("a", "b", "c") }),
  fc.constant({ do: "press" as const }),
  fc.record({ do: fc.constant("wait" as const), ms: fc.constantFrom(1_000, 3_000, 5_999, 6_000, 9_000) }),
  fc.constant({ do: "answer" as const }),
);

async function settle() {
  for (let i = 0; i < 5; i++) await Promise.resolve();
}

async function run(steps: Step[]) {
  const clock = new Clock();
  const started: Act[] = [];
  const answered: Act[] = [];
  const undone: Act[] = [];
  const answers: Array<(r: Result) => void> = [];
  /** Why each act's write began early, if it did: a press or a later hold. */
  const pushed = new Set<number>();
  const q = new HeldQueue<Act>(MS, clock, { writing: (a) => started.push({ ...a, writtenAt: clock.now }), written: (a) => answered.push(a), changed: () => {} });
  const live = new Map<string, Act>();
  let n = 0;

  for (const s of steps) {
    if (s.do === "hold") {
      const act: Act = { key: s.key, n: n++, heldAt: clock.now, commit: () => new Promise<Result>((resolve) => answers.push(resolve)) };
      for (const other of live.values()) if (other.key !== s.key) pushed.add(other.n);
      live.set(s.key, act);
      q.hold(act);
    } else if (s.do === "undo") {
      const got = q.undo(s.key);
      if (got) undone.push(got);
      expect(got === null || !started.some((a) => a.n === got.n), "Undo took back an act whose write had started").toBe(true);
    } else if (s.do === "press") {
      for (const a of live.values()) pushed.add(a.n);
      void q.flush();
    } else if (s.do === "wait") clock.advance(s.ms);
    else answers.shift()?.({ ok: true, message: "" });
    await settle();
    for (const a of [...started, ...undone]) if (live.get(a.key)?.n === a.n) live.delete(a.key);

    expect(new Set(started.map((a) => a.n)).size, "an act was written twice").toBe(started.length);
    expect(started.filter((a) => undone.some((u) => u.n === a.n)), "an act was written after Undo").toEqual([]);
    expect(started.map((a) => a.n), "acts were written out of the order held").toEqual([...started.map((a) => a.n)].sort((x, y) => x - y));
    expect(q.size, "more than one act waits").toBeLessThanOrEqual(1);
    for (const a of started) expect(pushed.has(a.n) || a.writtenAt! - a.heldAt >= MS, `act ${a.n} was written before its ${MS} ms without a press`).toBe(true);
  }
}

describe("held Undo", () => {
  it("never writes an act twice, after Undo, out of order, or before its time unless pressed", async () => {
    await fc.assert(fc.asyncProperty(fc.array(step, { maxLength: 30 }), run), { numRuns: 500 });
  });

  it("Reject A, Reject B before A's write ends, Undo: A is written and B is not", async () => {
    const clock = new Clock();
    const written: string[] = [];
    const q = new HeldQueue<HeldAct>(MS, clock, { writing: () => {}, written: (a) => written.push(a.key), changed: () => {} });
    let answerA: (r: Result) => void = () => {};
    q.hold({ key: "A", commit: () => new Promise((resolve) => (answerA = resolve)) });
    q.hold({ key: "B", commit: async () => ({ ok: true, message: "" }) });
    expect(q.undo("B")).not.toBeNull();
    answerA({ ok: true, message: "" });
    clock.advance(MS * 2);
    await settle();
    expect(written).toEqual(["A"]);
  });
});
