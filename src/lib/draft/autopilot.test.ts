import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { askAboutThinDraft, autopilotPlan, startFirstDrafts } from "./autopilot";

// Before step 2 of D-506: first drafts start at plan confirm only. `first-drafts-reading.test.ts` holds step 2.
const startAutopilot = (db: Parameters<typeof startFirstDrafts>[0], gw: AiGateway, rfp_id: string) => startFirstDrafts(db, gw, rfp_id, "plan");
import type { DraftResult } from "./draft";

/** D-519: drafting waits for the pursue decision again, for this test only. */
const offBeforePursue = () => {
  vi.stubEnv("DRAFT_BEFORE_PURSUE", "off");
  onTestFinished(() => {
    vi.unstubAllEnvs();
  });
};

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
  beforeEach(() => {
    process.env.AUTOPILOT = "plan";
  });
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

  it("asks an expert where coverage is thin, unless one is already asked (AI plan 3.1)", () => {
    const { db, rfp, qs } = seed(["approved", "partial", "partial", "none"]);
    db.insert(S.sme_questions).values({ rfp_id: rfp.rfp_id, requirement_id: qs[2].requirement_id, domain: "information_security", subject: "s", body: "b", status: "pending_dispatch_approval" }).run();
    expect(autopilotPlan(db, rfp.rfp_id, 0.03, 0.01).ask).toEqual([qs[1].requirement_id]);
    // An answered question doesn't count: the new draft may still be missing something.
    db.update(S.sme_questions).set({ status: "answered" }).run();
    expect(autopilotPlan(db, rfp.rfp_id, 0.03, 0.01).ask).toEqual([qs[1].requirement_id, qs[2].requirement_id]);
  });

  // The cap is $20 per RFP (policy, 2026-11-11).
  it("keeps expert questions under the same spend cap", () => {
    const { db, rfp } = seed(["partial", "partial", "partial"]);
    const plan = autopilotPlan(db, rfp.rfp_id, 6, 4);
    expect(plan.fits).toBe(2);
    expect(plan.ask).toHaveLength(2);
    expect(plan.estimated_usd).toBe(20);
  });

  it("asks for the answer itself when a thin question's draft is declined, and nothing when the draft found everything", async () => {
    const { db, qs } = seed(["partial", "partial"]);
    const calls: string[] = [];
    const gw = {
      async generate(_task: unknown, input: { open_question: string }) {
        calls.push(input.open_question);
        return { ai_run_id: null, output: { status: "ok", result: { subject: "s", body: "b", suggested_due_days: 3 }, failure: null }, usage: { cost_usd: 0 } };
      },
    } as unknown as AiGateway;
    const declined = { status: "cannot_complete_safely", response_item: null } as unknown as DraftResult;
    const asked = await askAboutThinDraft(db, gw, { requirement_id: qs[0].requirement_id, draft: declined, correlation_id: "c" });
    expect(asked.sme_question_id).toBeTruthy();
    expect(calls).toEqual(["q0"]);
    const item = db.insert(S.response_items).values({ rfp_id: qs[1].rfp_id, requirement_id: qs[1].requirement_id, response_text: "Yes.", status: "drafted" }).returning().get();
    const complete = { status: "ok", response_item: item } as unknown as DraftResult;
    expect((await askAboutThinDraft(db, gw, { requirement_id: qs[1].requirement_id, draft: complete, correlation_id: "c" })).sme_question_id).toBeNull();
    // Asked once: a second pass over the same question asks nothing.
    expect((await askAboutThinDraft(db, gw, { requirement_id: qs[0].requirement_id, draft: declined, correlation_id: "c" })).sme_question_id).toBeNull();
    expect(calls).toHaveLength(1);
  });

  it("stops at the spend cap", () => {
    const { db, rfp } = seed(["approved", "approved", "approved"]);
    expect(autopilotPlan(db, rfp.rfp_id, 8).fits).toBe(2);
  });

  it("runs once: not when the RFP already has answers, and not when switched off", async () => {
    const { db, rfp, qs } = seed(["approved"]);
    process.env.AUTOPILOT = "off";
    expect(await startAutopilot(db, failing, rfp.rfp_id)).toEqual({ started: false, reason: "First drafts are off." });
    process.env.AUTOPILOT = "plan";
    db.insert(S.response_items).values({ rfp_id: rfp.rfp_id, requirement_id: qs[0].requirement_id, response_text: "Yes.", status: "drafted" }).run();
    expect(await startAutopilot(db, failing, rfp.rfp_id)).toMatchObject({ started: false });
  });

  it("starts a drafting job for the covered questions", async () => {
    const { db, rfp } = seed(["approved", "none"]);
    const r = await startAutopilot(db, failing, rfp.rfp_id);
    expect(r.started).toBe(true);
    // The run sets out its batch in the background; wait for it to finish.
    for (let i = 0; i < 100 && !db.select().from(S.jobs).get()!.finished_at; i++) await new Promise((ok) => setTimeout(ok, 10));
    const job = db.select().from(S.jobs).get()!;
    expect(job.kind).toBe("drafting");
    expect(job.payload).toMatchObject({ autopilot: true, gaps: 1, queued: 1 });
  });

  it("won't draft before the RFP may be drafted", async () => {
    offBeforePursue(); // D-519: the vault rule, with the switch turned back
    const { db, rfp } = seed(["approved"]);
    db.update(S.rfp_opportunities).set({ lifecycle_state: "decision_pending" }).run();
    expect((await startAutopilot(db, failing, rfp.rfp_id)).started).toBe(false);
  });
});
