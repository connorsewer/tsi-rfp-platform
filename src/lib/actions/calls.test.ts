import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { keptOutcome, keptResult } from "./calls";
import { defineAction, runAction } from "./define";
import { appendEvent } from "./events";
import type { Principal } from "./principal";

// Ask may act here (WO-ask step 2: ASK_ACTS on top of ASK and CSP=enforce); define.test.ts covers it off.
beforeEach(() => {
  vi.stubEnv("ASK", "on");
  vi.stubEnv("CSP", "enforce");
  vi.stubEnv("ASK_ACTS", "on");
});
afterEach(() => vi.unstubAllEnvs());

// WO-ask step 0b (H2): a replayed tool call with the same idempotency key writes once.

const joanna: Principal = { person_id: "p-joanna", actor_id: "joanna.neal", role: "writer", via: "ask", correlation_id: "ask.joanna.neal.t7" };

function setup() {
  const db = openDb(":memory:");
  const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "Calls", issuer_name: "Issuer", lifecycle_state: "drafting" }).returning().get();
  let runs = 0;
  const add = defineAction({
    name: "test_add_task",
    title: "Add a task",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({ rfp_id: z.string().min(1), title: z.string().min(1) }),
    rfp: (i) => i.rfp_id,
    run: async (i, { db, principal }) => {
      runs++;
      await new Promise((r) => setTimeout(r, 5));
      appendEvent(db, principal, { event_type: "task.added", rfp_id: i.rfp_id, metadata: { title: i.title } });
      return { ok: true, message: `Added "${i.title}" (${runs}).` };
    },
  });
  const added = () => db.select().from(S.workflow_events).where(eq(S.workflow_events.event_type, "task.added")).all();
  return { db, rfp_id: rfp.rfp_id, add, added, runs: () => runs };
}

describe("one write per tool call", () => {
  it("answers a replayed call with its first result and runs nothing", async () => {
    const { db, rfp_id, add, added, runs } = setup();
    const first = await runAction(add, joanna, { rfp_id, title: "Call the buyer" }, { db, idempotency_key: "ask.joanna.neal.t7:3" });
    const again = await runAction(add, joanna, { rfp_id, title: "Call the buyer" }, { db, idempotency_key: "ask.joanna.neal.t7:3" });
    expect(again).toEqual(first);
    expect(runs()).toBe(1);
    expect(added()).toHaveLength(1);
    expect(await runAction(add, joanna, { rfp_id, title: "Call the buyer" }, { db, idempotency_key: "ask.joanna.neal.t7:4" })).toMatchObject({ ok: true });
    expect(runs()).toBe(2);
  });

  it("waits for a call still running instead of starting a second", async () => {
    const { db, rfp_id, add, runs } = setup();
    const [a, b] = await Promise.all([
      runAction(add, joanna, { rfp_id, title: "x" }, { db, idempotency_key: "k" }),
      runAction(add, joanna, { rfp_id, title: "x" }, { db, idempotency_key: "k" }),
    ]);
    expect(b).toEqual(a);
    expect(runs()).toBe(1);
  });

  it("refuses a key that belongs to another act or another person", async () => {
    const { db, rfp_id, add } = setup();
    await runAction(add, joanna, { rfp_id, title: "x" }, { db, idempotency_key: "k" });
    const other = defineAction({ ...add, name: "test_other_act" });
    expect(await runAction(other, joanna, { rfp_id, title: "x" }, { db, idempotency_key: "k" })).toMatchObject({ ok: false, code: "invalid_input" });
    expect(await runAction(add, { ...joanna, actor_id: "neil.brooks" }, { rfp_id, title: "x" }, { db, idempotency_key: "k" })).toMatchObject({ ok: false, code: "invalid_input" });
  });

  it("keeps no refusal, so the same call runs once what refused it has changed", async () => {
    const { db, rfp_id, add, runs } = setup();
    db.update(S.rfp_opportunities).set({ lifecycle_state: "won_closed" }).where(eq(S.rfp_opportunities.rfp_id, rfp_id)).run();
    expect(await runAction(add, joanna, { rfp_id, title: "x" }, { db, idempotency_key: "k" })).toMatchObject({ ok: false, code: "rfp_closed" });
    db.update(S.rfp_opportunities).set({ lifecycle_state: "drafting" }).where(eq(S.rfp_opportunities.rfp_id, rfp_id)).run();
    expect(await runAction(add, joanna, { rfp_id, title: "x" }, { db, idempotency_key: "k" })).toMatchObject({ ok: true });
    expect(runs()).toBe(1);
  });

  it("keeps nothing when the run throws, so a retry runs", async () => {
    const { db, rfp_id, add } = setup();
    let fail = true;
    const flaky = defineAction({ ...add, name: "test_flaky", run: () => { if (fail) throw new Error("disk full"); return { ok: true, message: "ok" }; } });
    await expect(runAction(flaky, joanna, { rfp_id, title: "x" }, { db, idempotency_key: "k" })).rejects.toThrow("disk full");
    fail = false;
    expect(await runAction(flaky, joanna, { rfp_id, title: "x" }, { db, idempotency_key: "k" })).toEqual({ ok: true, message: "ok" });
  });
  it("keeps what the caller made of the result in the same row, and a replay still gets the act's own result (S2d)", async () => {
    const { db, rfp_id, add, runs } = setup();
    const row = (key: string) => db.select().from(S.action_calls).where(eq(S.action_calls.idempotency_key, key)).get()!;
    const first = await runAction(add, joanna, { rfp_id, title: "x" }, { db, idempotency_key: "k", keep: (r) => ({ shown: (r as { message: string }).message }) });
    expect(keptResult(row("k").result)).toEqual(first);
    expect(keptOutcome(row("k").result)).toEqual({ shown: 'Added "x" (1).' });
    expect(await runAction(add, joanna, { rfp_id, title: "x" }, { db, idempotency_key: "k" })).toEqual(first);
    expect(runs()).toBe(1);
    // Kept without one, the row is the result as it always was, and has no outcome.
    const plain = await runAction(add, joanna, { rfp_id, title: "y" }, { db, idempotency_key: "k2" });
    expect(row("k2").result).toEqual(plain);
    expect(keptOutcome(row("k2").result)).toBeUndefined();
  });
});
