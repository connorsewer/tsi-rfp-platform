import { afterEach, describe, expect, it } from "vitest";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { autopilotPlan, startAutopilot } from "./autopilot";

function seed(levels: Array<"approved" | "partial" | "none" | null>) {
  const db = openDb(":memory:");
  const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "R", issuer_name: "I", lifecycle_state: "drafting" }).returning().get();
  const qs = levels.map((_, i) =>
    db.insert(S.requirements).values({ rfp_id: rfp.rfp_id, ordinal: i, source_label: `1.0${i}`, category: "security", requirement_text: `q${i}`, normalized_requirement: `q${i}` }).returning().get(),
  );
  const rows = qs.flatMap((q, i) => (levels[i] ? [{ r: q.requirement_id, l: levels[i], c: null, s: null }] : []));
  db.insert(S.workflow_events).values({ correlation_id: "t", rfp_id: rfp.rfp_id, event_type: "library.coverage_read", actor_type: "system", actor_id: "t", metadata: { rows } }).run();
  return { db, rfp, qs };
}

const failing = { generate: async () => { throw new Error("offline"); }, judge: async () => { throw new Error("offline"); } } as unknown as AiGateway;

describe("autopilot first drafts (AI plan phase 3)", () => {
  afterEach(() => {
    delete process.env.AUTOPILOT;
  });

  it("drafts what the library covers and leaves the rest to an expert", () => {
    const { db, rfp, qs } = seed(["approved", "none", "partial", null]);
    const plan = autopilotPlan(db, rfp.rfp_id, 0.03);
    expect(plan.draft).toEqual([qs[0].requirement_id, qs[2].requirement_id, qs[3].requirement_id]);
    expect(plan.gaps).toEqual([qs[1].requirement_id]);
    expect(plan.fits).toBe(3);
  });

  it("stops at the spend cap", () => {
    const { db, rfp } = seed(["approved", "approved", "approved"]);
    expect(autopilotPlan(db, rfp.rfp_id, 0.4).fits).toBe(2);
  });

  it("runs once: not when the RFP already has answers, and not when switched off", async () => {
    const { db, rfp, qs } = seed(["approved"]);
    process.env.AUTOPILOT = "off";
    expect(await startAutopilot(db, failing, rfp.rfp_id)).toEqual({ started: false, reason: "Autopilot is off." });
    delete process.env.AUTOPILOT;
    db.insert(S.response_items).values({ rfp_id: rfp.rfp_id, requirement_id: qs[0].requirement_id, response_text: "Yes.", status: "drafted" }).run();
    expect(await startAutopilot(db, failing, rfp.rfp_id)).toMatchObject({ started: false });
  });

  it("starts a drafting job for the covered questions", async () => {
    const { db, rfp } = seed(["approved", "none"]);
    const r = await startAutopilot(db, failing, rfp.rfp_id);
    expect(r.started).toBe(true);
    const job = db.select().from(S.jobs).get()!;
    expect(job.kind).toBe("drafting");
    expect(job.payload).toMatchObject({ autopilot: true, gaps: 1, queued: 1 });
  });

  it("won't draft before the RFP may be drafted", async () => {
    const { db, rfp } = seed(["approved"]);
    db.update(S.rfp_opportunities).set({ lifecycle_state: "decision_pending" }).run();
    expect((await startAutopilot(db, failing, rfp.rfp_id)).started).toBe(false);
  });
});
