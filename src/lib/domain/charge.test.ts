import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { appendEvent, viaOf } from "@/lib/actions/events";
import { defineAction, runAction } from "@/lib/actions/define";
import type { Principal } from "@/lib/actions/principal";
import { defineJobKind, drain, enqueue } from "@/lib/chain/queue";
import { chargeOfPayload, chargeTo, chargedToStarter, currentCharge, type Charge } from "./charge";
import { openDb } from "./db";
import { recordEvent } from "./events";
import * as S from "./schema";

// WO-ask step 0b: who the work in progress is for, and how its act arrived.

const joanna: Principal = { person_id: "p-joanna", actor_id: "joanna.neal", role: "writer", via: "ask", correlation_id: "turn-7" };

const seen: Record<string, Charge> = {};
defineJobKind("t_charge", {
  run: async ({ db, job }) => {
    seen[job.correlation_id] = currentCharge();
    db.update(S.jobs).set({ status: "succeeded", progress: 1, finished_at: new Date().toISOString() }).where(eq(S.jobs.job_id, job.job_id)).run();
  },
});

describe("the charge", () => {
  it("is the system's outside any act, and the act's inside it, through what it awaits", async () => {
    expect(currentCharge()).toEqual({ owner: "system", via: null });
    const inside = await chargeTo({ owner: "joanna.neal", via: "ask" }, async () => {
      await new Promise((r) => setTimeout(r, 1));
      return currentCharge();
    });
    expect(inside).toEqual({ owner: "joanna.neal", via: "ask" });
    expect(currentCharge()).toEqual({ owner: "system", via: null });
  });

  it("reads a run's owner from its payload, and nothing named is the system", () => {
    expect(chargeOfPayload({ spend_owner: "joanna.neal", via: "button" })).toEqual({ owner: "joanna.neal", via: "button" });
    expect(chargeOfPayload({ spend_owner: "joanna.neal", via: "anything" })).toEqual({ owner: "joanna.neal", via: null });
    expect(chargeOfPayload({ actor_id: "joanna.neal" })).toEqual({ owner: "system", via: null });
    expect(chargeOfPayload(null)).toEqual({ owner: "system", via: null });
    expect(chargedToStarter("joanna.neal")).toEqual({ spend_owner: "joanna.neal", via: "button" });
    expect(chargeTo({ owner: "joanna.neal", via: "ask" }, () => chargedToStarter("joanna.neal"))).toEqual({ spend_owner: "joanna.neal", via: "ask" });
  });

  it("runs an act for its person, so its events carry how it arrived", async () => {
    const db = openDb(":memory:");
    const def = defineAction({
      name: "t_note",
      title: "Note",
      class: "do",
      who: "writer",
      undo: "none",
      input: z.object({}),
      run: (_i, ctx) => {
        recordEvent(ctx.db, { correlation_id: ctx.principal.correlation_id, event_type: "task.added", actor_type: "user", actor_id: ctx.principal.actor_id });
        return currentCharge();
      },
    });
    expect(await runAction(def, joanna, {}, { db })).toEqual({ owner: "joanna.neal", via: "ask" });
    expect(db.select().from(S.workflow_events).get()?.metadata).toEqual({ via: "ask" });
  });

  it("charges a background run to whoever its row names, never to the act that started the worker", async () => {
    const db = openDb(":memory:");
    await chargeTo({ owner: "joanna.neal", via: "button" }, async () => {
      enqueue(db, { kind: "t_charge", rfp_id: null, correlation_id: "set-off", progress_message: "x" });
      enqueue(db, { kind: "t_charge", rfp_id: null, correlation_id: "draft-all", progress_message: "x", payload: chargedToStarter("joanna.neal") });
    });
    await drain(db);
    expect(seen["set-off"]).toEqual({ owner: "system", via: null });
    expect(seen["draft-all"]).toEqual({ owner: "joanna.neal", via: "button" });
  });
});

describe("via on the record (H5)", () => {
  it("appendEvent writes who acted, the act's correlation id and how it arrived", () => {
    const db = openDb(":memory:");
    const row = appendEvent(db, joanna, { event_type: "task.added", rfp_id: null, metadata: { task_id: "t1" } });
    expect(row).toMatchObject({ actor_type: "user", actor_id: "joanna.neal", correlation_id: "turn-7", metadata: { task_id: "t1", via: "ask" } });
    expect(appendEvent(db, { ...joanna, actor_id: "agent.helper", via: "mcp" }, { event_type: "task.added", rfp_id: null }).actor_type).toBe("integration");
  });

  it("reads via from the stored field, so an ask- id from Library search is not counted as Ask", () => {
    const db = openDb(":memory:");
    const search = recordEvent(db, { correlation_id: "ask-1696000000", event_type: "task.added", actor_type: "user", actor_id: "joanna.neal" });
    expect(viaOf(search)).toBeNull();
    expect(viaOf(appendEvent(db, joanna, { event_type: "task.added", rfp_id: null }))).toBe("ask");
    expect(viaOf({ metadata: { via: "carrier pigeon" } })).toBeNull();
  });
});
