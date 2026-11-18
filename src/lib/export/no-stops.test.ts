import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { signOffFinalQa, startFinalQa } from "./final-qa";
import { authorizeSubmission, recordReceipt } from "./submission";

/**
 * Connor's rule (D-545): nothing in Signet stops a bid going out. Final QA, its sign-off, the authorization and the
 * receipt are records of who did what and what was still open then, never a gate. The only refusals left are the ones
 * that stop no work: no such RFP, no named person, the same act done twice, and an RFP already sent or closed.
 */

afterEach(() => vi.unstubAllEnvs());

const JOANA = "joana.reyes";

/** An RFP still waiting on its pursue decision (Lite drafts before it), with work open everywhere and nothing confirmed. */
function seed(lifecycle_state: (typeof S.rfp_opportunities.$inferInsert)["lifecycle_state"] = "decision_pending") {
  const db = openDb(":memory:");
  const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "Open RFP", issuer_name: "Issuer", lifecycle_state }).returning().get();
  const [q1, q2] = ["1.01", "1.02"].map((label, i) =>
    db.insert(S.requirements).values({ rfp_id: rfp.rfp_id, ordinal: i, source_label: label, category: "security", requirement_text: label, normalized_requirement: label }).returning().get(),
  );
  db.insert(S.response_items).values({ rfp_id: rfp.rfp_id, requirement_id: q1.requirement_id, response_text: "We answer within [To confirm: How many days?] days.", status: "drafted" }).run();
  return { db, rfp, q2 };
}

const rfpRow = (db: Db, rfp_id: string) => db.select().from(S.rfp_opportunities).where(eq(S.rfp_opportunities.rfp_id, rfp_id)).get()!;
const lastEvent = (db: Db, type: string) =>
  db
    .select()
    .from(S.workflow_events)
    .all()
    .filter((e) => e.event_type === type)
    .at(-1)!;
const openChecks = (e: { metadata: unknown }) => ((e.metadata as { open?: { check: string }[] }).open ?? []).map((o) => o.check);

describe.each([
  ["the old way", { FINAL_QA_START: "press", SEND_CHECKS: "all" }],
  ["the Lite switches", { FINAL_QA_START: "itself", SEND_CHECKS: "at_approval" }],
])("nothing stops the bid, with %s", (_, env) => {
  const stub = () => Object.entries(env).forEach(([k, v]) => vi.stubEnv(k, v));

  it("starts final QA before the pursue decision, with questions not done and checks open, and records what was open", () => {
    stub();
    const { db, rfp } = seed();
    const r = startFinalQa(db, { rfp_id: rfp.rfp_id, started_by: JOANA });
    expect(r.ok).toBe(true);
    expect(rfpRow(db, rfp.rfp_id).lifecycle_state).toBe("final_qa");
    const e = lastEvent(db, "final_qa.started");
    expect(e).toMatchObject({ actor_id: JOANA, previous_state: "decision_pending" });
    expect(openChecks(e)).toContain("questions_approved");
  });

  it("signs off with no note from before final QA, starting it in the same act, and records what was open", () => {
    stub();
    const { db, rfp } = seed("drafting");
    const r = signOffFinalQa(db, { rfp_id: rfp.rfp_id, signed_off_by: JOANA, note: "" });
    expect(r.ok && r.status.state).toBe("signed_off");
    expect(lastEvent(db, "final_qa.started")).toMatchObject({ actor_id: JOANA, previous_state: "drafting" });
    const e = lastEvent(db, "final_qa.signed_off");
    expect(e).toMatchObject({ actor_id: JOANA, reason: null });
    expect(openChecks(e)).toContain("questions_approved");
  });

  it("authorizes with a blank, open checks, no reason and no condition, and records each", () => {
    stub();
    const { db, rfp } = seed();
    const r = authorizeSubmission(db, { rfp_id: rfp.rfp_id, authorized_by: JOANA, submission_method: "portal", conditions: [], package_version: "v1" });
    expect(r.ok).toBe(true);
    expect(rfpRow(db, rfp.rfp_id).lifecycle_state).toBe("submission_ready");
    const e = lastEvent(db, "submission.authorized");
    expect(e.previous_state).toBe("decision_pending");
    const unmet = (e.metadata as { unmet_items: string[] }).unmet_items;
    expect(unmet).toEqual(expect.arrayContaining(["questions_approved", "no_guess_blanks", "final_qa"]));
  });

  it("records a receipt with no authorization in Signet, and the RFP waits on its outcome", () => {
    stub();
    const { db, rfp } = seed();
    const r = recordReceipt(db, { rfp_id: rfp.rfp_id, submitted_by: JOANA, submission_method: "portal", confirmation_type: "portal_screen", evidence_references: [] });
    expect(r.ok).toBe(true);
    expect(rfpRow(db, rfp.rfp_id).lifecycle_state).toBe("awaiting_outcome");
    const e = lastEvent(db, "submission.receipt_recorded");
    expect(e).toMatchObject({ previous_state: "decision_pending", reason: "Authorized outside Signet." });
    expect((e.metadata as { authorized_in_signet: boolean }).authorized_in_signet).toBe(false);
  });

  it("keeps what went out: a question never approved in Signet is kept at its latest version and named, and no decision is noted", () => {
    stub();
    const { db, rfp } = seed();
    const draft = db.select().from(S.response_items).get()!;
    const r = recordReceipt(db, { rfp_id: rfp.rfp_id, submitted_by: JOANA, submission_method: "portal", confirmation_type: "portal_screen", evidence_references: [] });
    expect(r.ok && r.value.shipped_response_item_ids).toEqual([draft.response_item_id]);
    expect(lastEvent(db, "submission.receipt_recorded").metadata).toMatchObject({ unapproved: [draft.response_item_id], no_decision: true });
  });
});

describe("the refusals that stop no work", () => {
  it("each act refuses an RFP already closed (a receipt is kept, the state stays), and final QA refuses a second start or sign-off", () => {
    const { db, rfp } = seed("lost_closed");
    expect(startFinalQa(db, { rfp_id: rfp.rfp_id, started_by: JOANA }).ok).toBe(false);
    expect(signOffFinalQa(db, { rfp_id: rfp.rfp_id, signed_off_by: JOANA, note: "" }).ok).toBe(false);
    expect(authorizeSubmission(db, { rfp_id: rfp.rfp_id, authorized_by: JOANA, submission_method: "portal", conditions: [], package_version: "v1" }).ok).toBe(false);

    // A receipt for an RFP already closed adds evidence and never moves its outcome back.
    expect(recordReceipt(db, { rfp_id: rfp.rfp_id, submitted_by: JOANA, submission_method: "portal", confirmation_type: "portal_screen", evidence_references: [] }).ok).toBe(true);
    expect(rfpRow(db, rfp.rfp_id).lifecycle_state).toBe("lost_closed");

    const open = seed("drafting");
    expect(startFinalQa(open.db, { rfp_id: open.rfp.rfp_id, started_by: JOANA }).ok).toBe(true);
    expect(startFinalQa(open.db, { rfp_id: open.rfp.rfp_id, started_by: JOANA })).toEqual({ ok: false, error: "Final QA has already started." });
    expect(signOffFinalQa(open.db, { rfp_id: open.rfp.rfp_id, signed_off_by: JOANA, note: "" }).ok).toBe(true);
    expect(signOffFinalQa(open.db, { rfp_id: open.rfp.rfp_id, signed_off_by: JOANA, note: "" })).toEqual({ ok: false, error: "Final QA is already signed off." });
  });
});
