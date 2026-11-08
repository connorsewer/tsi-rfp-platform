import { clearFixturePeople, seedAccounts } from "@/test/people";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { policy } from "@/config/policy";
import { cardViews, mintCard, press } from "@/lib/actions/cards";
import { runAction, type ActionDef, type ActionPreview } from "@/lib/actions/define";
import type { Principal } from "@/lib/actions/principal";
import { isActionRefusal } from "@/lib/actions/refusal";
import { openDb, type Db } from "@/lib/domain/db";
import type { RfpLifecycleState } from "@/lib/domain/enums";
import * as S from "@/lib/domain/schema";
import { DECISION_ACTIONS } from "./decision-actions";
import { decisionHistory } from "./decision";
import { decisionView, pursueForm } from "./decision-view";

/**
 * The pursue decision, its revision and work before the decision on Ask's always-human card. The card is
 * made from the RFP alone, draws the Decision page's own form with the props the page gives it, and only the person's press
 * fills the choice and the reasons, recorded as theirs via Ask.
 */

beforeEach(() => {
  vi.stubEnv("ASK", "on");
  vi.stubEnv("CSP", "enforce");
  vi.stubEnv("ASK_ACTS", "on");
});
afterEach(() => vi.unstubAllEnvs());

const joanna: Principal = { person_id: "p-joanna", actor_id: "joanna.neal", role: "writer", via: "ask", correlation_id: "ask.joanna.neal.t7" };
const nikki: Principal = { person_id: "p-nikki", actor_id: "nikki.parker", role: "super_admin", via: "ask", correlation_id: "ask.nikki.parker.t3" };
/** Each at their own card, from whatever surface: the press route gives each press its own correlation id. */
const pressedBy = (p: Principal): Principal => ({ ...p, via: "button", correlation_id: `press-${p.actor_id}` });

const RECORD = DECISION_ACTIONS.bid_decision_record as unknown as ActionDef;
const REVISE = DECISION_ACTIONS.bid_decision_revise as unknown as ActionDef;
const AUTHORIZE = DECISION_ACTIONS.pre_decision_authorize as unknown as ActionDef;

/** SGI waiting on its decision, with a package that suggests more diligence and the Triage checks on the record. */
function setup(lifecycle_state: RfpLifecycleState = "decision_pending", opts: { pkg?: boolean } = {}) {
  const db = openDb(":memory:");
  db.insert(S.people)
    .values([
      { person_id: "p-dana", name: "Dana Whitfield", title: "Chief Revenue Officer" },
      { person_id: "p-neil", name: "Neil Brooks", title: null },
    ])
    .run();
  // D-447: the two who act here sign in, as live; nobody else is on People.
  clearFixturePeople(db);
  seedAccounts(db, joanna, nikki);
  const rfp = db
    .insert(S.rfp_opportunities)
    .values({ rfp_name: "SGI Benefits Admin", issuer_name: "SGI", lifecycle_state, opportunity_owner_id: "nikki.parker", submission_deadline: "2026-11-20T22:00:00.000Z" })
    .returning()
    .get();
  db.insert(S.portal_checklists).values({ rfp_id: rfp.rfp_id, portal_name: "SaskTenders", downloadable_files_checked: true, attested_by: "nikki.parker", attested_at: "2026-10-08T15:00:00.000Z" }).run();
  const pkg = opts.pkg === false ? null : packageOn(db, rfp.rfp_id, 1);
  return { db, rfp_id: rfp.rfp_id, pkg_id: pkg?.decision_package_id ?? null };
}

function packageOn(db: Db, rfp_id: string, version: number) {
  return db
    .insert(S.triage_decision_packages)
    .values({
      rfp_id,
      version,
      package_completeness_summary: "Attested.",
      executive_summary: "A fit for benefits administration; the licence gate needs a look first.",
      gate_summary: {},
      attractiveness_summary: {},
      delivery_feasibility_summary: {},
      risk_summary: {},
      recommended_decision: "needs_diligence",
      recommended_support_tier: "standard",
      recommendation_confidence: 0.64,
      generated_at: `2026-10-0${8 + version}T15:00:00.000Z`,
    })
    .returning()
    .get();
}

/** A decision already recorded, as the page's button records it. */
const decided = (db: Db, rfp_id: string, decision: string, lifecycle_state: RfpLifecycleState) => {
  db.insert(S.bid_decisions)
    .values({ rfp_id, decision: decision as never, decision_source: "standard_owner_decision", decision_owner_id: "nikki.parker", rationale: "Inside our footprint.", system_recommendation: "needs_diligence", next_action: "Assign the tier" })
    .run();
  db.update(S.rfp_opportunities).set({ lifecycle_state }).where(eq(S.rfp_opportunities.rfp_id, rfp_id)).run();
};

const drawn = async (def: ActionDef, db: Db, input: Record<string, unknown>, who: Principal = joanna): Promise<ActionPreview> => {
  const p = await def.preview!(input as never, { db, principal: who });
  if (isActionRefusal(p)) throw new Error(`${def.name} refused: ${p.message}`);
  return p;
};
const refused = async (def: ActionDef, db: Db, input: Record<string, unknown>, who: Principal = joanna) => {
  const p = await def.preview!(input as never, { db, principal: who });
  return isActionRefusal(p) ? p.message : `drew: ${p.says}`;
};

async function minted(db: Db, def: ActionDef, input: Record<string, unknown>, who: Principal = joanna) {
  const r = await mintCard(db, def, who, input);
  if (!r.ok) throw new Error(r.message);
  return r.card_id;
}

const decisions = (db: Db, rfp_id: string) => db.select().from(S.bid_decisions).where(eq(S.bid_decisions.rfp_id, rfp_id)).all();
const eventOf = (db: Db, type: (typeof S.workflow_events.$inferSelect)["event_type"]) => db.select().from(S.workflow_events).where(eq(S.workflow_events.event_type, type)).all().at(-1);
const stateOf = (db: Db, rfp_id: string) => db.select().from(S.rfp_opportunities).where(eq(S.rfp_opportunities.rfp_id, rfp_id)).get()!.lifecycle_state;

/** The person's own fields as the page's form sends them for the suggestion: needs more diligence, in the owner's lane. */
const theirs = { decision: "needs_diligence", decision_source: "standard_owner_decision", rationale: "The licence gate needs a look first.", next_action: "Finish the diligence, then decide" };

describe("the pursue decision's card is drawn from the RFP alone", () => {
  it("names the RFP and its package, reads the package and decision in force, and offers the page's choices with nothing picked", async () => {
    const { db, rfp_id, pkg_id } = setup();
    const p = await drawn(RECORD, db, { rfp_id, decision_package_id: pkg_id });
    expect(p.says).toBe("Record the pursue decision on SGI Benefits Admin, from its decision package of Oct 9, under your name");
    expect(Object.keys(p.versions).sort()).toEqual([`bid_decisions:${rfp_id}`, `rfp_state:${rfp_id}`, `triage_decision_packages:${rfp_id}`]);
    expect(p.versions[`rfp_state:${rfp_id}`]).toBe("decision_pending");
    expect(p.offers?.decision).toEqual({
      options: [
        { value: "pursue", label: "Pursue" },
        { value: "no_pursue", label: "Do not pursue" },
        { value: "conditional_pursue", label: "Pursue with conditions" },
        { value: "needs_diligence", label: "Needs more diligence" },
        { value: "park_pending_information", label: "Wait until information arrives" },
      ],
      // The package's suggestion is the page's dashed mark, never a pick.
      suggested: "needs_diligence",
    });
    expect(p.offers?.decision_owner_id?.options).toEqual([
      { value: "p-dana", label: "Dana Whitfield, Chief Revenue Officer" },
      { value: "p-neil", label: "Neil Brooks" },
      { value: "p-joanna", label: "Joanna Neal" },
      { value: "p-nikki", label: "Nikki Parker" },
    ]);
    expect(p.offers?.evidence_reference_ids?.options?.map((o) => o.label)).toEqual(["Blockers and conditions", "Attractiveness", "Feasibility", "Risk", "Support tier", "Missing information"]);
    // The card's form is the page's, drawn from the page's own read: the props it passes DecisionForm but the person and the submit.
    expect(p.form).toEqual(pursueForm(decisionView(db, rfp_id)!));
    expect(Object.keys(p.form!).sort()).toEqual(["decisionPackageId", "decisions", "evidence", "executives", "nextActions", "systemRecommendation"]);
  });

  it("offers only no pursue before a package exists, with no suggestion and no evidence to tick", async () => {
    const { db, rfp_id } = setup("analysis_in_progress", { pkg: false });
    const p = await drawn(RECORD, db, { rfp_id, decision_package_id: null });
    // Pressing can only record a no-pursue, so the card says so, and Ask can tell the person a pursue waits on the package.
    expect(p.says).toBe("Record a no-pursue decision on SGI Benefits Admin without a decision package, under your name");
    expect(p.offers?.decision).toEqual({ options: [{ value: "no_pursue", label: "Do not pursue" }], suggested: null });
    expect(p.offers?.evidence_reference_ids).toEqual({ asked: false });
    expect(p.form).toMatchObject({ systemRecommendation: null, decisionPackageId: null, decisions: ["no_pursue"], evidence: [] });
  });

  it("says nothing about the Triage checks while D-520's switch is at its default", async () => {
    const { db, rfp_id, pkg_id } = setup();
    db.delete(S.portal_checklists).where(eq(S.portal_checklists.rfp_id, rfp_id)).run();
    const p = await drawn(RECORD, db, { rfp_id, decision_package_id: pkg_id });
    expect(p.form).toEqual(pursueForm(decisionView(db, rfp_id)!));
    expect(p.shows).not.toHaveProperty("waits");
  });

  it("says above the page's form that a pursue waits on the Triage checks with D-520's switch on, as the page does, until they are confirmed (D-151)", async () => {
    vi.stubEnv("TRIAGE_CHECKS_BLOCK", "on");
    onTestFinished(() => {
      vi.unstubAllEnvs();
    });
    const { db, rfp_id, pkg_id } = setup();
    db.delete(S.portal_checklists).where(eq(S.portal_checklists.rfp_id, rfp_id)).run();
    const p = await drawn(RECORD, db, { rfp_id, decision_package_id: pkg_id });
    const waits = "A pursue waits on the Triage checks. Confirm them on Triage › Files and checks; a no-pursue does not.";
    expect(p.form).toEqual({ ...pursueForm(decisionView(db, rfp_id)!), waits });
    expect(p.shows).toMatchObject({ waits });
    // Every decision is still offered: the press refuses a pursue with the page's sentence, and a no-pursue records.
    expect(p.offers?.decision?.options?.map((o) => o.value)).toContain("pursue");
  });

  it("refuses a package that is not the latest, and an RFP whose decision is in force or not open yet", async () => {
    const { db, rfp_id, pkg_id } = setup();
    const newer = packageOn(db, rfp_id, 2);
    expect(await refused(RECORD, db, { rfp_id, decision_package_id: pkg_id })).toBe("That is not the RFP's latest decision package. Read Decision again for its id.");
    expect(await refused(RECORD, db, { rfp_id, decision_package_id: null })).toBe("That is not the RFP's latest decision package. Read Decision again for its id.");
    expect(await refused(RECORD, db, { rfp_id, decision_package_id: newer.decision_package_id })).toMatch(/^drew: /);
    const bare = setup("decision_pending", { pkg: false });
    expect(await refused(RECORD, bare.db, { rfp_id: bare.rfp_id, decision_package_id: "pkg-9" })).toBe("No decision package yet, so there is none to name. A no-pursue is recorded without one.");

    decided(db, rfp_id, "pursue", "pursue_approved");
    expect(await refused(RECORD, db, { rfp_id, decision_package_id: newer.decision_package_id })).toBe(
      'A pursue decision is already recorded on this RFP: "Pursue". A super admin revises it on Decision until the plan starts.',
    );
    const early = setup("decision_package_ready");
    expect(await refused(RECORD, early.db, { rfp_id: early.rfp_id, decision_package_id: early.pkg_id })).toBe("No pursue decision is open on this RFP yet.");
  });

  it("takes the later of two decisions recorded in the same instant as the one in force", () => {
    const { db, rfp_id } = setup();
    const at = "2026-10-13T15:00:00.000Z";
    for (const decision of ["needs_diligence", "pursue"] as const) {
      db.insert(S.bid_decisions)
        .values({ rfp_id, decision, decision_source: "standard_owner_decision", decision_owner_id: "nikki.parker", decided_at: at, rationale: "Inside our footprint.", system_recommendation: "needs_diligence", next_action: "Assign the tier" })
        .run();
    }
    expect(decisionHistory(db, rfp_id).map((d) => d.decision)).toEqual(["pursue", "needs_diligence"]);
  });

  it("still offers the decision while one that waits leaves the RFP waiting, as the page does", async () => {
    const { db, rfp_id, pkg_id } = setup();
    decided(db, rfp_id, "needs_diligence", "decision_pending");
    expect(await refused(RECORD, db, { rfp_id, decision_package_id: pkg_id })).toMatch(/^drew: /);
  });

  it("revises only a decision in force, before the plan starts, as a super admin's card that names it (D-091)", async () => {
    const { db, rfp_id, pkg_id } = setup();
    expect(await refused(REVISE, db, { rfp_id, decision_package_id: pkg_id }, nikki)).toBe("There is no decision to revise yet. Record one first.");
    decided(db, rfp_id, "needs_diligence", "decision_pending");
    expect(await refused(REVISE, db, { rfp_id, decision_package_id: pkg_id }, nikki)).toBe('"Needs more diligence" leaves the RFP waiting on its pursue decision. Record the decision rather than revise it.');
    decided(db, rfp_id, "pursue", "pursue_approved");
    const p = await drawn(REVISE, db, { rfp_id, decision_package_id: pkg_id }, nikki);
    expect(p.says).toBe('Record a revised pursue decision on SGI Benefits Admin in place of "Pursue", which stays on the record, from its decision package of Oct 9, under your name');
    expect(p.form).toEqual({ ...pursueForm(decisionView(db, rfp_id)!), actLabel: "Record revised decision" });
    db.update(S.rfp_opportunities).set({ lifecycle_state: "drafting" }).where(eq(S.rfp_opportunities.rfp_id, rfp_id)).run();
    expect(await refused(REVISE, db, { rfp_id, decision_package_id: pkg_id }, nikki)).toBe("The plan has started, so the decision cannot be revised here. Close the RFP, or reopen it, from its details.");
    // A writer gets no revision card at all: it is a super admin's act.
    expect(await mintCard(db, REVISE, joanna, { rfp_id, decision_package_id: pkg_id })).toMatchObject({ ok: false, code: "not_allowed" });
  });
});

describe("the pursue decision's card is made empty and filled only by the person's press", () => {
  it("holds only the context, refuses a person field Ask named, and draws the page's form with the suggestion marked", async () => {
    const { db, rfp_id, pkg_id } = setup();
    const named = await mintCard(db, RECORD, joanna, { rfp_id, decision_package_id: pkg_id, decision: "pursue", rationale: "the rationale is: pursue it" });
    expect(named).toMatchObject({ ok: false, code: "invalid_input", message: "decision, rationale are the person's to fill on the card. Call it again without them; never pick or write for them." });
    const id = await minted(db, RECORD, { rfp_id, decision_package_id: pkg_id });
    expect(db.select().from(S.proposed_changes).where(eq(S.proposed_changes.proposed_change_id, id)).get()!.action_input).toEqual({ rfp_id, decision_package_id: pkg_id });

    const view = (await cardViews(db, joanna, [joanna.correlation_id]))[id];
    expect(view.form).toEqual({ kind: "pursue", props: pursueForm(decisionView(db, rfp_id)!), rfp_id, actor_id: joanna.actor_id });
    expect(view.person?.map((f) => [f.name, f.kind, f.required, f.when])).toEqual([
      ["decision", "choice", true, null],
      ["decision_source", "choice", true, null],
      ["decision_owner_id", "choice", true, { field: "decision_source", is: ["executive_override"] }],
      ["rationale", "words", true, null],
      ["override_reason", "words", true, { field: "decision", differs: true }],
      ["next_action", "line", true, null],
      ["conditions", "lines", false, null],
      ["evidence_reference_ids", "picks", false, null],
    ]);
    expect(view.person?.find((f) => f.name === "decision")?.suggested).toBe("needs_diligence");
    expect(view.person?.find((f) => f.name === "decision_source")?.options.map((o) => o.value)).toEqual(["standard_owner_decision", "owner_pre_decided", "executive_override"]);
    expect(view.person?.filter((f) => f.suggested !== null).map((f) => f.name)).toEqual(["decision"]);
  });

  it("records the suggestion as the person's, via Ask on the card's turn, and sends no override or executive it did not ask for", async () => {
    const { db, rfp_id, pkg_id } = setup();
    const id = await minted(db, RECORD, { rfp_id, decision_package_id: pkg_id });
    const r = await press(db, pressedBy(joanna), { card_id: id, decision: "accepted", edits: { ...theirs, override_reason: "typed before switching", decision_owner_id: "p-dana", conditions: ["Licence in hand by award"] } });
    expect(r).toMatchObject({ ok: true, message: "Decision recorded. The RFP stays where it is." });
    expect(decisions(db, rfp_id)).toMatchObject([{ decision: "needs_diligence", decision_owner_id: "joanna.neal", override_flag: false, override_reason: null, conditions: ["Licence in hand by award"], decision_package_id: pkg_id }]);
    expect(eventOf(db, "bid_decision.recorded")).toMatchObject({ actor_id: "joanna.neal", correlation_id: joanna.correlation_id, metadata: { via: "ask", turn_id: joanna.correlation_id, rationale_from: "typed" } });
    expect(eventOf(db, "proposed_change.accepted")?.metadata).toMatchObject({ rationale_from: "typed" });
  });

  it("asks why only when the pick differs from the suggestion, and refuses it without the reason", async () => {
    const { db, rfp_id, pkg_id } = setup();
    const id = await minted(db, RECORD, { rfp_id, decision_package_id: pkg_id });
    const pass = { ...theirs, decision: "no_pursue", rationale: "Services Not Offered.", next_action: "Closed." };
    expect(await press(db, pressedBy(joanna), { card_id: id, decision: "accepted", edits: pass })).toMatchObject({
      ok: false,
      message: 'Nothing was recorded: the card\'s field "Why, and why it differs from the suggestion" is empty. Fill it in and press again.',
    });
    expect(decisions(db, rfp_id)).toEqual([]);
    expect(await press(db, pressedBy(joanna), { card_id: id, decision: "accepted", edits: { ...pass, override_reason: "Services Not Offered." } })).toMatchObject({ ok: true, message: "Decision recorded as an override. The RFP is now closed (not pursued)." });
    expect(decisions(db, rfp_id)).toMatchObject([{ decision: "no_pursue", override_flag: true, override_reason: "Services Not Offered." }]);
  });

  it("asks who decided only on an executive override, required then, and from the people the page lists", async () => {
    const { db, rfp_id, pkg_id } = setup();
    const id = await minted(db, RECORD, { rfp_id, decision_package_id: pkg_id });
    const exec = { ...theirs, decision_source: "executive_override" };
    expect(await press(db, pressedBy(joanna), { card_id: id, decision: "accepted", edits: exec })).toMatchObject({ ok: false, message: 'Nothing was recorded: nothing is picked for "Executive who decided". Choose one and press again.' });
    expect(await press(db, pressedBy(joanna), { card_id: id, decision: "accepted", edits: { ...exec, decision_owner_id: "p-ghost" } })).toMatchObject({ ok: false, message: expect.stringMatching(/^That press did not count: the card does not offer that change/) });
    expect(decisions(db, rfp_id)).toEqual([]);
    expect(await press(db, pressedBy(joanna), { card_id: id, decision: "accepted", edits: { ...exec, decision_owner_id: "p-dana" } })).toMatchObject({ ok: true });
    expect(decisions(db, rfp_id)).toMatchObject([{ decision_source: "executive_override", decision_owner_id: "p-dana" }]);
  });

  it("refuses a press without a required field, a choice the card does not offer, or a change to what Ask gave it, and runs nothing", async () => {
    const { db, rfp_id, pkg_id } = setup();
    const id = await minted(db, RECORD, { rfp_id, decision_package_id: pkg_id });
    const at = (edits: Record<string, unknown>) => press(db, pressedBy(joanna), { card_id: id, decision: "accepted", edits });
    const { decision: _d, ...unpicked } = theirs;
    expect(await at(unpicked)).toMatchObject({ ok: false, message: 'Nothing was recorded: nothing is picked for "Decision". Choose one and press again.' });
    expect(await at({ ...theirs, rationale: "  " })).toMatchObject({ ok: false, message: 'Nothing was recorded: the card\'s field "Rationale" is empty. Fill it in and press again.' });
    // `committee_decision` is in the enum for older rows, never offered.
    for (const edits of [{ ...theirs, decision_source: "committee_decision" }, { ...theirs, evidence_reference_ids: ["package:other:gates"] }, { ...theirs, decision_package_id: null }])
      expect(await at(edits)).toMatchObject({ ok: false, code: "invalid_input", message: expect.stringMatching(/^That press did not count/) });
    expect(decisions(db, rfp_id)).toEqual([]);

    // Before a package exists, a pursue isn't offered at all.
    const bare = setup("analysis_in_progress", { pkg: false });
    const early = await minted(bare.db, RECORD, { rfp_id: bare.rfp_id, decision_package_id: null });
    expect(await press(bare.db, pressedBy(joanna), { card_id: early, decision: "accepted", edits: { ...theirs, decision: "pursue" } })).toMatchObject({ ok: false, message: expect.stringMatching(/^That press did not count/) });
    expect(await press(bare.db, pressedBy(joanna), { card_id: early, decision: "accepted", edits: { ...theirs, decision: "no_pursue", rationale: "Not our line." } })).toMatchObject({ ok: true });
    expect(decisions(bare.db, bare.rfp_id)).toMatchObject([{ decision: "no_pursue", decision_package_id: null, override_flag: false }]);
  });

  it("goes stale when a decision is recorded elsewhere first", async () => {
    const { db, rfp_id, pkg_id } = setup();
    const id = await minted(db, RECORD, { rfp_id, decision_package_id: pkg_id });
    await runAction(RECORD, { ...nikki, via: "button" }, { rfp_id, decision_package_id: pkg_id, ...theirs, conditions: [], override_reason: "", evidence_reference_ids: [], decision_owner_id: "" }, { db });
    expect(await press(db, pressedBy(joanna), { card_id: id, decision: "accepted", edits: theirs })).toMatchObject({ ok: false, code: "moved_on", message: expect.stringMatching(/the pursue decision changed after this card was made/) });
    expect(decisions(db, rfp_id)).toHaveLength(1);
  });

  it("revises the decision in force as the super admin's, with the earlier one kept", async () => {
    const { db, rfp_id, pkg_id } = setup();
    decided(db, rfp_id, "pursue", "pursue_approved");
    const id = await minted(db, REVISE, { rfp_id, decision_package_id: pkg_id }, nikki);
    const r = await press(db, pressedBy(nikki), { card_id: id, decision: "accepted", edits: { ...theirs, rationale: "The licence is not in hand yet." } });
    expect(r).toMatchObject({ ok: true, message: "Decision revised. The RFP is now in Triage." });
    expect(decisions(db, rfp_id).map((d) => d.decision).sort()).toEqual(["needs_diligence", "pursue"]);
    expect(stateOf(db, rfp_id)).toBe("decision_pending");
    expect(eventOf(db, "bid_decision.revised")).toMatchObject({ actor_id: "nikki.parker", metadata: { via: "ask", turn_id: nikki.correlation_id, rationale_from: "typed" } });
  });
});

describe("work before the decision on Ask's always-human card", () => {
  it("is drawn from the RFP alone, with the policy's cap as the app's figure and no escalation owner asked", async () => {
    const { db, rfp_id } = setup();
    const p = await drawn(AUTHORIZE, db, { rfp_id });
    expect(p.says).toBe("Authorize work on SGI Benefits Admin before its pursue decision, under your name");
    expect(Object.keys(p.versions).sort()).toEqual([`bid_decisions:${rfp_id}`, `pre_decision_work_authorizations:${rfp_id}`, `rfp_state:${rfp_id}`]);
    expect(p.offers).toEqual({ effort_cap_hours: { suggested: String(policy.decision.pre_decision_effort_cap_hours.value) }, escalation_owner_id: { asked: false } });
    expect(p.shows).toMatchObject({ cap_hours: policy.decision.pre_decision_effort_cap_hours.value, permitted: policy.decision.pre_decision_permitted_task_types.value });
  });

  it("refuses where the page would not offer it: work already authorized, a decision recorded, or an RFP not yet waiting on one", async () => {
    const { db, rfp_id } = setup();
    await runAction(AUTHORIZE, { ...nikki, via: "button" }, { rfp_id, effort_cap_hours: 16, escalation_owner_id: "", rationale: "The pricing model takes a week." }, { db });
    expect(await refused(AUTHORIZE, db, { rfp_id })).toBe("Work before the decision is already authorized on this RFP: 16 hours, by Nikki Parker.");
    const pursued = setup();
    decided(pursued.db, pursued.rfp_id, "pursue", "pursue_approved");
    expect(await refused(AUTHORIZE, pursued.db, { rfp_id: pursued.rfp_id })).toBe('A pursue decision is already recorded on this RFP: "Pursue". No work waits on it.');
    const early = setup("analysis_in_progress", { pkg: false });
    expect(await refused(AUTHORIZE, early.db, { rfp_id: early.rfp_id })).toMatch(/^Pre-decision work authorization runs from /);
  });

  it("takes the cap and the rationale only from the person's press, and records them as theirs via Ask", async () => {
    const { db, rfp_id } = setup();
    expect(await mintCard(db, AUTHORIZE, joanna, { rfp_id, effort_cap_hours: 40 })).toMatchObject({ ok: false, message: expect.stringMatching(/^effort_cap_hours is the person's to fill on the card/) });
    const id = await minted(db, AUTHORIZE, { rfp_id });
    const view = (await cardViews(db, joanna, [joanna.correlation_id]))[id];
    expect(view.person?.map((f) => [f.name, f.kind, f.required])).toEqual([
      ["effort_cap_hours", "number", true],
      ["rationale", "words", true],
    ]);
    expect(view.person?.[0].suggested).toBe(String(policy.decision.pre_decision_effort_cap_hours.value));
    expect(await press(db, pressedBy(joanna), { card_id: id, decision: "accepted", edits: { rationale: "The pricing model takes a week." } })).toMatchObject({
      ok: false,
      message: 'Nothing was recorded: the card\'s field "Hours allowed before the decision" is empty. Fill it in and press again.',
    });
    expect(stateOf(db, rfp_id)).toBe("decision_pending");
    const r = await press(db, pressedBy(joanna), { card_id: id, decision: "accepted", edits: { effort_cap_hours: 12, rationale: "The pricing model takes a week.", escalation_owner_id: "p-dana" } });
    expect(r).toMatchObject({ ok: true, message: "12 hours authorized. The RFP now reads work started, decision pending." });
    // The page names no escalation owner, so the run takes the RFP's opportunity owner, as it does at the page's button.
    expect(db.select().from(S.pre_decision_work_authorizations).all()).toMatchObject([{ effort_cap_hours: 12, authorized_by: "joanna.neal", escalation_owner_id: "nikki.parker" }]);
    expect(eventOf(db, "predecision_work.authorized")).toMatchObject({ actor_id: "joanna.neal", metadata: { via: "ask", turn_id: joanna.correlation_id, rationale_from: "typed", rationale: "The pricing model takes a week." } });
  });
});
