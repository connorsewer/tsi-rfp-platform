import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import { rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { confirmNoArtifacts } from "@/lib/export/submission";
import { openActs } from "@/lib/today/acts";
import { personNextStep, planNextStep, setNextStep } from "./next-step";
import { rfpOpenWork } from "./open-work-lines";
import { portfolioRows } from "./portfolio";

const NOW = new Date("2026-09-23T12:00:00Z");

/** A drafting RFP with nothing on it: open work's lead is the buyer's forms (`required_artifacts`). */
function seed(lifecycle_state: "drafting" | "decision_pending" = "drafting") {
  const db = openDb(":memory:");
  const rfp = db
    .insert(rfp_opportunities)
    // A stored line from before D-481 step 5: no person's mark, so nothing shows it.
    .values({ rfp_name: "SGI collections", issuer_name: "Saskatchewan Government Insurance", lifecycle_state, submission_deadline: "2026-10-22T20:00:00.000Z", next_action: "Draft the responses", next_action_due_at: "2026-10-01" })
    .returning()
    .get();
  const row = () => db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp.rfp_id)).get()!;
  const checks = () => new Set(rfpOpenWork(db, rfp.rfp_id).lines.map((l) => l.check));
  return { db, rfp, row, checks };
}

describe("an RFP's next step in a person's words (D-213)", () => {
  it("sets the line and due day over the item leading now, and takes it off to nothing", () => {
    const { db, rfp, row, checks } = seed();
    expect(setNextStep(db, { rfp_id: rfp.rfp_id, text: "  Waiting on the buyer's addendum. ", due: "2026-10-30", actor_id: "nikki.parker" })).toMatchObject({ ok: true });
    expect(row()).toMatchObject({ next_action: "Waiting on the buyer's addendum", next_action_set: { text: "Waiting on the buyer's addendum", by: "nikki.parker", over: { check: "required_artifacts" } } });
    expect(row().next_action_due_at).toMatch(/^2026-10-3[01]T/);
    expect(personNextStep(row(), checks())).not.toBeNull();

    // A second change keeps its due day when none is given; the same line again is refused.
    const due = row().next_action_due_at;
    expect(setNextStep(db, { rfp_id: rfp.rfp_id, text: "Call the buyer", actor_id: "neil.brooks" })).toMatchObject({ ok: true });
    expect(row()).toMatchObject({ next_action: "Call the buyer", next_action_due_at: due, next_action_set: { by: "neil.brooks" } });
    expect(setNextStep(db, { rfp_id: rfp.rfp_id, text: "Call the buyer", actor_id: "neil.brooks" })).toMatchObject({ ok: false, message: "That is the next step already." });

    // Taking it off leaves no line: the stage's old stored one never comes back.
    expect(setNextStep(db, { rfp_id: rfp.rfp_id, text: null, actor_id: "nikki.parker" })).toMatchObject({ ok: true });
    expect(row()).toMatchObject({ next_action: null, next_action_due_at: null, next_action_set: null });
    expect(setNextStep(db, { rfp_id: rfp.rfp_id, text: null, actor_id: "nikki.parker" }).ok).toBe(false);
    expect(db.select().from(workflow_events).where(eq(workflow_events.event_type, "rfp.next_step_set")).all()).toHaveLength(3);
  });

  it("clears by itself when the line it was written over is done, and setting it again writes a fresh item (Code MUST 1)", () => {
    const { db, rfp, row, checks } = seed();
    setNextStep(db, { rfp_id: rfp.rfp_id, text: "Waiting on the buyer's forms", actor_id: "nikki.parker" });
    expect(confirmNoArtifacts(db, { rfp_id: rfp.rfp_id, actor_id: "nikki.parker", note: "The RFP asks for no forms." }).ok).toBe(true);
    expect(checks().has("required_artifacts")).toBe(false);
    expect(personNextStep(row(), checks())).toBeNull();

    // Nobody sees it now: there is nothing to take off, Ask's preview shows no line before, and the same words save.
    expect(setNextStep(db, { rfp_id: rfp.rfp_id, text: null, actor_id: "nikki.parker" }).ok).toBe(false);
    const plan = planNextStep(db, { rfp_id: rfp.rfp_id, text: "Waiting on the buyer's forms", actor_id: "nikki.parker" });
    expect(plan).toMatchObject({ ok: true, shown: null });
    expect(setNextStep(db, { rfp_id: rfp.rfp_id, text: "Waiting on the buyer's forms", actor_id: "nikki.parker" }).ok).toBe(true);
    const over = row().next_action_set?.over;
    expect(over).not.toEqual({ check: "required_artifacts" });
    expect(over && "check" in over && checks().has(over.check)).toBe(true);
    expect(personNextStep(row(), checks())).not.toBeNull();
  });

  it("comes back when the check it was written over opens again: a pure read, nothing to undo (Code SHOULD)", () => {
    const rfp = { lifecycle_state: "drafting" as const, next_action: "Waiting on Joana", next_action_set: { text: "Waiting on Joana", by: "nikki.parker", at: NOW.toISOString(), over: { check: "questions_approved" } } };
    expect(personNextStep(rfp, new Set(["questions_approved"]))).not.toBeNull();
    expect(personNextStep(rfp, new Set(["final_qa"]))).toBeNull();
    expect(personNextStep(rfp, new Set(["questions_approved", "final_qa"]))).not.toBeNull();
    // Sent or closed, it never shows.
    expect(personNextStep({ ...rfp, lifecycle_state: "submitted" }, new Set(["questions_approved"]))).toBeNull();
  });

  it("before drafting, holds while the RFP is at the stage it was written at", () => {
    const { db, rfp, row } = seed("decision_pending");
    setNextStep(db, { rfp_id: rfp.rfp_id, text: "Waiting on Barb", actor_id: "nikki.parker" });
    expect(row().next_action_set?.over).toEqual({ stage: "decision_pending" });
    expect(personNextStep(row(), null)).not.toBeNull();
    db.update(rfp_opportunities).set({ lifecycle_state: "pursue_approved" }).run();
    expect(personNextStep(row(), null)).toBeNull();
  });

  it("a line set before D-481 step 5 has no item, so it holds until a person takes it off", () => {
    const { db, rfp, row, checks } = seed();
    const was = { next_action: "Draft the responses", next_action_due_at: "2026-10-01" };
    db.update(rfp_opportunities).set({ next_action: "Waiting on legal", next_action_set: { text: "Waiting on legal", by: "nikki.parker", at: NOW.toISOString(), was } }).run();
    expect(personNextStep(row(), checks())).not.toBeNull();
    expect(personNextStep(row(), null)).not.toBeNull();
    expect(setNextStep(db, { rfp_id: rfp.rfp_id, text: null, actor_id: "nikki.parker" }).ok).toBe(true);
    expect(row()).toMatchObject({ next_action: null, next_action_set: null });
  });

  it("refuses an empty line, a long one, a sent RFP, and no person", () => {
    const { db, rfp } = seed();
    expect(setNextStep(db, { rfp_id: rfp.rfp_id, text: "  ", actor_id: "n.p" }).ok).toBe(false);
    expect(setNextStep(db, { rfp_id: rfp.rfp_id, text: "x".repeat(161), actor_id: "n.p" }).ok).toBe(false);
    expect(setNextStep(db, { rfp_id: rfp.rfp_id, text: "Call", actor_id: " " }).ok).toBe(false);
    db.update(rfp_opportunities).set({ lifecycle_state: "submitted" }).run();
    expect(setNextStep(db, { rfp_id: rfp.rfp_id, text: "Call", actor_id: "n.p" }).ok).toBe(false);
  });

  it("holds over Today's top act on the RFP list, with who set it; the stage's stored line never shows", () => {
    const { db, rfp } = seed();
    const acts = openActs(db, "nobody", NOW);
    const before = portfolioRows(db, NOW, acts).find((r) => r.rfp_id === rfp.rfp_id)!;
    expect(before.next_action).not.toBe("Draft the responses");
    expect(before.next_action_due_at).not.toBe("2026-10-01");
    setNextStep(db, { rfp_id: rfp.rfp_id, text: "Waiting on the buyer's addendum", actor_id: "nikki.parker" });
    expect(portfolioRows(db, NOW, acts).find((r) => r.rfp_id === rfp.rfp_id)).toMatchObject({ next_action: "Waiting on the buyer's addendum", next_action_href: null, next_step_by: "Nikki Parker" });
  });
});

describe("a next step that cleared by itself is named on Activity (Design, D-481 step 5)", () => {
  it("names the line, who set it and when, until a person puts it back or it is removed", async () => {
    const { activityView } = await import("@/lib/activity/activity-view");
    const { db, rfp, row } = seed();
    setNextStep(db, { rfp_id: rfp.rfp_id, text: "Waiting on the buyer's forms", due: "2026-10-30", actor_id: "nikki.parker" });
    expect(activityView(db, rfp.rfp_id).cleared).toBeNull();
    confirmNoArtifacts(db, { rfp_id: rfp.rfp_id, actor_id: "nikki.parker", note: "The RFP asks for no forms." });
    const { cleared } = activityView(db, rfp.rfp_id);
    expect(cleared).toMatchObject({ text: "Waiting on the buyer's forms", by: "Nikki Parker", due: "2026-10-30" });

    // Put it back: the same words and due day, under the presser's name, over what leads now.
    expect(setNextStep(db, { rfp_id: rfp.rfp_id, text: cleared!.text, due: cleared!.due, actor_id: "neil.brooks" }).ok).toBe(true);
    expect(row()).toMatchObject({ next_action: "Waiting on the buyer's forms", next_action_set: { by: "neil.brooks" } });
    expect(row().next_action_due_at).toMatch(/^2026-10-3[01]T/);
    expect(activityView(db, rfp.rfp_id).cleared).toBeNull();

    // A line a person removed is not "removed by itself"; neither is anything on a sent RFP.
    setNextStep(db, { rfp_id: rfp.rfp_id, text: null, actor_id: "neil.brooks" });
    expect(activityView(db, rfp.rfp_id).cleared).toBeNull();
  });
});
