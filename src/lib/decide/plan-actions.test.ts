import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import { recordEvent } from "@/lib/domain/events";
import { jobs, project_milestones, rfp_opportunities, support_tier_assignments, tasks, triage_decision_packages, workflow_events } from "@/lib/domain/schema";
import { cardViews, mintCard, press } from "@/lib/actions/cards";
import { runAction, type ActionDef, type ActionPreview } from "@/lib/actions/define";
import type { Principal } from "@/lib/actions/principal";
import { isActionRefusal } from "@/lib/actions/refusal";
import { recordKickoffAnswers } from "./kickoff";
import { PLAN_ACTIONS } from "./plan-actions";

// The tracer bullet: Plan & assign's acts are definitions, and each refuses a closed RFP.

const NEIL: Principal = { person_id: "p-neil", actor_id: "neil.carter", role: "writer", via: "button", correlation_id: "c-1" };

function setup(lifecycle_state: "drafting" | "lost_closed") {
  const db = openDb(":memory:");
  const rfp = db.insert(rfp_opportunities).values({ rfp_name: "Plan actions", issuer_name: "Issuer", lifecycle_state, submission_deadline: "2026-11-20T22:00:00.000Z" }).returning().get();
  const task = db.insert(tasks).values({ rfp_id: rfp.rfp_id, task_type: "drafting", title: "Draft security answers", owner_role: "proposal_writer", start_at: "2026-11-05T00:00:00.000Z", due_at: "2026-11-10T00:00:00.000Z" }).returning().get();
  const milestone = db.insert(project_milestones).values({ rfp_id: rfp.rfp_id, milestone_type: "internal_review", title: "Internal review", planned_at: "2026-11-15T00:00:00.000Z" }).returning().get();
  return { db, rfp_id: rfp.rfp_id, task_id: task.task_id, milestone_id: milestone.milestone_id };
}

/** One well-formed input per Plan act, so the closed check is what refuses it. */
function inputs(ids: { rfp_id: string; task_id: string; milestone_id: string }): Record<keyof typeof PLAN_ACTIONS, unknown> {
  const { rfp_id, task_id, milestone_id } = ids;
  return {
    plan_draw: { rfp_id },
    plan_sort_forms: { rfp_id },
    plan_move_form: { rfp_id, required_artifact_id: "ra-1", kind: "form" },
    exhibit_place_set: { rfp_id, required_artifact_id: "ra-1", goes_in: "upload" },
    plan_edit_form: { rfp_id, required_artifact_id: "ra-1", name: "Signed addenda", timing: null, condition: null },
    plan_unmerge_form: { rfp_id, required_artifact_id: "ra-1" },
    plan_confirm: { rfp_id, tier: "standard", override_reason: "", kickoff_waiver_reason: "" },
    plan_set_tier: { rfp_id, tier: "standard", override_reason: "" },
    plan_save_kickoff_answers: { rfp_id, answers: {}, asked: [] },
    plan_set_kickoff_questions: { questions: [{ id: null, text: "Who is the buyer's decision maker?" }] },
    plan_assign_task: { rfp_id, task_id, owner_id: "p-neil" },
    plan_set_task_status: { rfp_id, task_id, status: "complete" },
    plan_add_task: { rfp_id, title: "Book the courier", due: "2026-11-18" },
    plan_edit_task: { rfp_id, task_id, title: "Draft the security answers", due: "2026-11-11" },
    plan_remove_task: { rfp_id, task_id },
    plan_edit_milestone: { rfp_id, milestone_id, title: "Red team", date: "2026-11-16" },
    plan_set_milestone_status: { rfp_id, milestone_id, status: "complete" },
  };
}

describe("Plan & assign definitions", () => {
  it("are registered under their own names", () => {
    for (const [key, def] of Object.entries(PLAN_ACTIONS)) expect(def.name).toBe(key);
  });

  it("each refuses a closed RFP and writes nothing", async () => {
    const ids = setup("lost_closed");
    const before = ids.db.select().from(workflow_events).all().length;
    const touching = (Object.values(PLAN_ACTIONS) as ActionDef[]).filter((d) => d.rfp);
    expect(touching.length).toBe(Object.keys(PLAN_ACTIONS).length - 1); // the kick-off questions belong to no one RFP
    for (const def of touching) {
      const r = await runAction(def, { ...NEIL, role: "super_admin" }, inputs(ids)[def.name as keyof typeof PLAN_ACTIONS], { db: ids.db });
      expect(r, def.name).toMatchObject({ ok: false, code: "rfp_closed" });
    }
    expect(ids.db.select().from(workflow_events).all().length).toBe(before);
  });

  it("runs on an open RFP as the principal", async () => {
    const ids = setup("drafting");
    const r = await runAction(PLAN_ACTIONS.plan_add_task, NEIL, inputs(ids).plan_add_task, { db: ids.db });
    expect(r).toEqual({ ok: true, message: "Task added." });
    const [ev] = ids.db.select().from(workflow_events).where(eq(workflow_events.event_type, "task.added")).all();
    expect(ev).toMatchObject({ actor_id: "neil.carter", actor_type: "user" });
  });

  it("keeps the button's words for a missing tier", async () => {
    const ids = setup("drafting");
    const r = await runAction(PLAN_ACTIONS.plan_confirm, NEIL, { rfp_id: ids.rfp_id, tier: "", override_reason: "", kickoff_waiver_reason: "" }, { db: ids.db });
    expect(r).toMatchObject({ ok: false, code: "invalid_input", message: "Choose a tier." });
  });

  it("leaves the kick-off questions to a super admin", async () => {
    const ids = setup("drafting");
    const r = await runAction(PLAN_ACTIONS.plan_set_kickoff_questions, NEIL, inputs(ids).plan_set_kickoff_questions, { db: ids.db });
    expect(r).toMatchObject({ ok: false, code: "not_allowed" });
  });
});

/**
 * "Confirm tier and plan" on Ask's always-human card. The card is drawn from the RFP alone, offered only
 * where the page offers the act, and the tier and the reasons are the person's, asked as the page's form asks them.
 */
describe("Confirm tier and plan on Ask's always-human card", () => {
  beforeEach(() => {
    vi.stubEnv("ASK", "on");
    vi.stubEnv("CSP", "enforce");
    vi.stubEnv("ASK_ACTS", "on");
  });
  afterEach(() => vi.unstubAllEnvs());

  const JOANNA: Principal = { person_id: "p-joanna", actor_id: "joanna.neal", role: "writer", via: "ask", correlation_id: "ask.joanna.neal.t2" };
  const atHerCard: Principal = { ...JOANNA, via: "button", correlation_id: "press-1" };
  const CONFIRM = PLAN_ACTIONS.plan_confirm as unknown as ActionDef;

  /** Riverbend, pursued, with a plan drafted for the package's suggested tier, standard. */
  function pursued(lifecycle_state: "pursue_approved" | "tier_assigned" | "decision_pending" | "drafting" = "pursue_approved", opts: { plan?: boolean } = {}) {
    const db = openDb(":memory:");
    const rfp = db.insert(rfp_opportunities).values({ rfp_name: "Riverbend Delinquent Tax", issuer_name: "Riverbend County", lifecycle_state, submission_deadline: "2026-11-20T22:00:00.000Z" }).returning().get();
    const rfp_id = rfp.rfp_id;
    db.insert(triage_decision_packages)
      .values({ rfp_id, package_completeness_summary: "Attested.", executive_summary: "A county tax book.", gate_summary: {}, attractiveness_summary: {}, delivery_feasibility_summary: {}, risk_summary: {}, recommended_decision: "pursue", recommended_support_tier: "standard", recommendation_confidence: 0.7 })
      .run();
    if (opts.plan !== false) {
      db.insert(project_milestones).values({ rfp_id, milestone_type: "submission", title: "Submit", planned_at: "2026-11-20T22:00:00.000Z", source_deadline: true }).run();
      db.insert(tasks).values({ rfp_id, task_type: "drafting", title: "Draft the collections approach", owner_role: "proposal_writer", start_at: "2026-11-02T00:00:00.000Z", due_at: "2026-11-12T00:00:00.000Z", ai_run_id: "run-1" }).run();
      recordEvent(db, { correlation_id: "plan-1", rfp_id, event_type: "project_plan.generated", actor_type: "system", actor_id: "decide.generatePlan", related_object_type: "rfp_opportunity", related_object_id: rfp_id, metadata: { tier: "standard" } });
    }
    return { db, rfp_id };
  }

  const preview = async (db: Db, rfp_id: string) => CONFIRM.preview!({ rfp_id } as never, { db, principal: JOANNA });
  const refusal = async (db: Db, rfp_id: string) => {
    const p = await preview(db, rfp_id);
    return isActionRefusal(p) ? p.message : `drew: ${p.says}`;
  };
  const stateOf = (db: Db, rfp_id: string) => db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get()!.lifecycle_state;

  it("names the RFP, reads the plan, the tier and the kick-off, and marks the suggestion without picking it", async () => {
    const { db, rfp_id } = pursued();
    const p = (await preview(db, rfp_id)) as ActionPreview;
    expect(p.says).toBe("Confirm the tier and plan for Riverbend Delinquent Tax, under your name");
    expect(Object.keys(p.versions).sort()).toEqual([`kickoff:${rfp_id}`, `plan:${rfp_id}`, `rfp_state:${rfp_id}`, `support_tier:${rfp_id}`]);
    expect(p.offers).toEqual({ tier: { suggested: "standard" } });
    expect(p.shows).toMatchObject({ suggested: "standard", planned_for: "standard", milestones: 1, tasks: 1, kickoff_recorded: false });
    // With the kick-off answers on the record the page asks no waiver reason, and neither does the card.
    recordKickoffAnswers(db, { rfp_id, actor_id: "joanna.neal", answers: ["Late notices reach the wrong address."] });
    const held = (await preview(db, rfp_id)) as ActionPreview;
    expect(held.offers).toEqual({ tier: { suggested: "standard" }, kickoff_waiver_reason: { asked: false } });
    expect(held.versions[`kickoff:${rfp_id}`]).not.toBe(p.versions[`kickoff:${rfp_id}`]);
  });

  it("refuses where the page offers nothing to confirm: not pursued, no plan, a plan being redrawn, or one already confirmed", async () => {
    const early = pursued("decision_pending");
    expect(await refusal(early.db, early.rfp_id)).toBe("The tier and plan are confirmed once the RFP is pursued.");
    const bare = pursued("pursue_approved", { plan: false });
    expect(await refusal(bare.db, bare.rfp_id)).toBe("The plan is not drafted yet. Draft it on Plan & assign, then confirm.");
    const redraw = pursued();
    const at = new Date().toISOString();
    redraw.db.insert(jobs).values({ kind: "plan", rfp_id: redraw.rfp_id, correlation_id: "plan-2", status: "running", started_at: at, heartbeat_at: at }).run();
    expect(await refusal(redraw.db, redraw.rfp_id)).toBe("The plan is being redrawn for the standard tier. Confirm it on Plan & assign when it is back.");
    const done = pursued("drafting");
    done.db.insert(support_tier_assignments).values({ rfp_id: done.rfp_id, recommended_tier: "standard", assigned_tier: "standard", assigned_by: "nikki.parker" }).run();
    expect(await refusal(done.db, done.rfp_id)).toBe("Confirmed: standard tier, recorded by Nikki Parker. The plan is the plan of record.");
  });

  it("is made with the tier and reasons empty, asked as the page asks them", async () => {
    const { db, rfp_id } = pursued();
    expect(await mintCard(db, CONFIRM, JOANNA, { rfp_id, tier: "white_glove" })).toMatchObject({ ok: false, message: expect.stringMatching(/^tier is the person's to fill on the card/) });
    const made = await mintCard(db, CONFIRM, JOANNA, { rfp_id });
    if (!made.ok) throw new Error(made.message);
    const view = (await cardViews(db, JOANNA, [JOANNA.correlation_id]))[made.card_id];
    expect(view.form).toBeNull();
    expect(view.person).toEqual([
      {
        name: "tier",
        label: "Support tier",
        kind: "choice",
        required: true,
        reasons: [],
        options: [
          { value: "white_glove", label: "White glove", hint: "A dedicated lead, a live kickoff, and custom strategy, research and design." },
          { value: "standard", label: "Standard", hint: "An assigned lead, a live kickoff, and standard strategy and templates." },
          { value: "automated", label: "Automated", hint: "An asynchronous kickoff, lead oversight only, and template design." },
        ],
        suggested: "standard",
        agrees: [],
        when: null,
      },
      { name: "override_reason", label: "Why this differs from the suggestion", kind: "words", required: true, reasons: [], options: [], suggested: null, agrees: [], when: { field: "tier", differs: true } },
      { name: "kickoff_waiver_reason", label: "Why there was no kick-off", kind: "line", required: false, reasons: [], options: [], suggested: null, agrees: [], when: null },
    ]);
  });

  it("takes the tier and reasons only from the person's press, asks why only for a tier other than the suggestion, and records them as theirs via Ask", async () => {
    const { db, rfp_id } = pursued();
    const made = await mintCard(db, CONFIRM, JOANNA, { rfp_id });
    if (!made.ok) throw new Error(made.message);
    const at = (edits: Record<string, unknown>) => press(db, atHerCard, { card_id: made.card_id, decision: "accepted", edits });
    expect(await at({ kickoff_waiver_reason: "Held offline." })).toMatchObject({ ok: false, message: 'Nothing was recorded: nothing is picked for "Support tier". Choose one and press again.' });
    expect(await at({ tier: "platinum" })).toMatchObject({ ok: false, message: expect.stringMatching(/^That press did not count/) });
    expect(await at({ tier: "white_glove" })).toMatchObject({ ok: false, message: 'Nothing was recorded: the card\'s field "Why this differs from the suggestion" is empty. Fill it in and press again.' });
    expect(stateOf(db, rfp_id)).toBe("pursue_approved");

    const r = await at({ tier: "standard", override_reason: "typed before switching back", kickoff_waiver_reason: "Held offline with the team." });
    expect(r).toMatchObject({ ok: true, message: expect.stringMatching(/^Standard tier recorded and the plan approved\. The RFP moves to drafting\. The missing kick-off is on the record\./) });
    expect(stateOf(db, rfp_id)).toBe("drafting");
    expect(db.select().from(support_tier_assignments).all()).toMatchObject([{ assigned_tier: "standard", assigned_by: "joanna.neal", override_flag: false, override_reason: null }]);
    const ev = (type: (typeof workflow_events.$inferSelect)["event_type"]) => db.select().from(workflow_events).where(eq(workflow_events.event_type, type)).get();
    expect(ev("support_tier.assigned")).toMatchObject({ actor_id: "joanna.neal", metadata: { via: "ask", turn_id: JOANNA.correlation_id, rationale_from: "typed" } });
    expect(ev("kickoff.waived")).toMatchObject({ reason: "Held offline with the team.", metadata: { via: "ask", turn_id: JOANNA.correlation_id } });
  });
});

describe("Set the support tier after the plan (D-220)", () => {
  beforeEach(() => {
    vi.stubEnv("ASK", "on");
    vi.stubEnv("CSP", "enforce");
    vi.stubEnv("ASK_ACTS", "on");
  });
  afterEach(() => vi.unstubAllEnvs());

  const NIKKI: Principal = { person_id: "p-nikki", actor_id: "nikki.parker", role: "writer", via: "ask", correlation_id: "ask.nikki.parker.t1" };
  const atHerCard: Principal = { ...NIKKI, via: "button", correlation_id: "press-1" };
  const SET = PLAN_ACTIONS.plan_set_tier as unknown as ActionDef;

  function rfpIn(lifecycle_state: "planning" | "drafting" | "pursue_approved" | "submitted", opts: { suggested?: boolean; tier?: "standard" } = {}) {
    const db = openDb(":memory:");
    const rfp = db.insert(rfp_opportunities).values({ rfp_name: "FAU Collections", issuer_name: "Florida Atlantic University", lifecycle_state, support_tier: opts.tier ?? null, submission_deadline: "2026-11-20T22:00:00.000Z" }).returning().get();
    if (opts.suggested) {
      db.insert(triage_decision_packages)
        .values({ rfp_id: rfp.rfp_id, package_completeness_summary: "Attested.", executive_summary: "A university.", gate_summary: {}, attractiveness_summary: {}, delivery_feasibility_summary: {}, risk_summary: {}, recommended_decision: "pursue", recommended_support_tier: "standard", recommendation_confidence: 0.7 })
        .run();
    }
    if (opts.tier) db.insert(support_tier_assignments).values({ rfp_id: rfp.rfp_id, recommended_tier: "standard", assigned_tier: opts.tier, assigned_by: "joanna.neal" }).run();
    return { db, rfp_id: rfp.rfp_id };
  }
  const refusal = async (db: Db, rfp_id: string) => {
    const p = await SET.preview!({ rfp_id } as never, { db, principal: NIKKI });
    return isActionRefusal(p) ? p.message : `drew: ${p.says}`;
  };
  const stateOf = (db: Db, rfp_id: string) => db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get()!;

  it("records a tier on an RFP the CRM brought in planning, with no suggestion on file, and moves it to drafting", async () => {
    const { db, rfp_id } = rfpIn("planning");
    expect(await refusal(db, rfp_id)).toBe("drew: Record FAU Collections's support tier, under your name, which moves it into drafting");
    const made = await mintCard(db, SET, NIKKI, { rfp_id });
    if (!made.ok) throw new Error(made.message);
    const r = await press(db, atHerCard, { card_id: made.card_id, decision: "accepted", edits: { tier: "white_glove" } });
    expect(r).toMatchObject({ ok: true, message: "White glove tier recorded. The RFP moves to drafting, and the branded proposal is open." });
    expect(stateOf(db, rfp_id)).toMatchObject({ lifecycle_state: "drafting", support_tier: "white_glove", next_action: "Draft the responses" });
    expect(db.select().from(support_tier_assignments).all()).toMatchObject([
      { assigned_tier: "white_glove", recommended_tier: "white_glove", override_flag: false, assigned_by: "nikki.parker", recommendation_rationale: "No suggestion was saved; the tier is the person's." },
    ]);
    const moved = db.select().from(workflow_events).where(eq(workflow_events.event_type, "rfp.state_changed")).get();
    expect(moved).toMatchObject({ previous_state: "planning", new_state: "drafting", actor_id: "nikki.parker" });
  });

  it("changes a recorded tier while drafting, asks why for one other than the suggestion, and leaves the state", async () => {
    const { db, rfp_id } = rfpIn("drafting", { suggested: true, tier: "standard" });
    expect(await refusal(db, rfp_id)).toBe("drew: Change FAU Collections's support tier from standard, under your name");
    const made = await mintCard(db, SET, NIKKI, { rfp_id });
    if (!made.ok) throw new Error(made.message);
    const at = (edits: Record<string, unknown>) => press(db, atHerCard, { card_id: made.card_id, decision: "accepted", edits });
    expect(await at({ tier: "white_glove" })).toMatchObject({ ok: false, message: 'Nothing was recorded: the card\'s field "Why this differs from the suggestion" is empty. Fill it in and press again.' });
    const r = await at({ tier: "white_glove", override_reason: "The provost asked for a call." });
    expect(r).toMatchObject({ ok: true, message: "White glove tier recorded over the suggested standard." });
    expect(stateOf(db, rfp_id)).toMatchObject({ lifecycle_state: "drafting", support_tier: "white_glove" });
    expect(db.select().from(support_tier_assignments).all()).toHaveLength(2);
  });

  it("refuses the tier on record, before the plan is confirmed, and once the package has gone out", async () => {
    const same = rfpIn("drafting", { suggested: true, tier: "standard" });
    const r = await runAction(PLAN_ACTIONS.plan_set_tier, { ...NIKKI, via: "button" }, { rfp_id: same.rfp_id, tier: "standard", override_reason: "" }, { db: same.db });
    expect(r).toMatchObject({ ok: false, message: "The tier is already standard." });
    const early = rfpIn("pursue_approved", { suggested: true });
    expect(await refusal(early.db, early.rfp_id)).toBe("The tier is confirmed with the plan on Plan & assign. Confirm them together there.");
    const gone = rfpIn("submitted", { suggested: true, tier: "standard" });
    expect(await refusal(gone.db, gone.rfp_id)).toBe("The package has gone out, so the tier stays as recorded.");
  });
});
