import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import { rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { openActs } from "@/lib/today/acts";
import { personNextStep, setNextStep } from "./next-step";
import { portfolioRows } from "./portfolio";

const NOW = new Date("2026-09-23T12:00:00Z");

function seed() {
  const db = openDb(":memory:");
  const rfp = db
    .insert(rfp_opportunities)
    .values({ rfp_name: "SGI collections", issuer_name: "Saskatchewan Government Insurance", lifecycle_state: "drafting", submission_deadline: "2026-10-22T20:00:00.000Z", next_action: "Draft the responses", next_action_due_at: "2026-10-01T16:00:00.000Z" })
    .returning()
    .get();
  const row = () => db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp.rfp_id)).get()!;
  return { db, rfp, row };
}

describe("an RFP's next step in a person's words (D-213)", () => {
  it("sets the line and due day, keeps the one it replaced, and takes it off back to that", () => {
    const { db, rfp, row } = seed();
    expect(setNextStep(db, { rfp_id: rfp.rfp_id, text: "  Waiting on the buyer's addendum. ", due: "2026-10-30", actor_id: "nikki.parker" })).toMatchObject({ ok: true });
    expect(row()).toMatchObject({ next_action: "Waiting on the buyer's addendum", next_action_set: { text: "Waiting on the buyer's addendum", by: "nikki.parker", was: { next_action: "Draft the responses", next_action_due_at: "2026-10-01T16:00:00.000Z" } } });
    expect(row().next_action_due_at).toMatch(/^2026-10-3[01]T/);

    // A second change keeps the app's line as the one to go back to, and its due day when none is given.
    const due = row().next_action_due_at;
    expect(setNextStep(db, { rfp_id: rfp.rfp_id, text: "Call the buyer", actor_id: "neil.brooks" })).toMatchObject({ ok: true });
    expect(row()).toMatchObject({ next_action: "Call the buyer", next_action_due_at: due, next_action_set: { by: "neil.brooks", was: { next_action: "Draft the responses" } } });
    expect(setNextStep(db, { rfp_id: rfp.rfp_id, text: "Call the buyer", actor_id: "neil.brooks" })).toMatchObject({ ok: false, message: "That is the next step already." });

    expect(setNextStep(db, { rfp_id: rfp.rfp_id, text: null, actor_id: "nikki.parker" })).toMatchObject({ ok: true });
    expect(row()).toMatchObject({ next_action: "Draft the responses", next_action_due_at: "2026-10-01T16:00:00.000Z", next_action_set: null });
    expect(setNextStep(db, { rfp_id: rfp.rfp_id, text: null, actor_id: "nikki.parker" }).ok).toBe(false);
    expect(db.select().from(workflow_events).where(eq(workflow_events.event_type, "rfp.next_step_set")).all()).toHaveLength(3);
  });

  it("stops counting as the person's once a stage step writes its own line", () => {
    const { db, rfp, row } = seed();
    setNextStep(db, { rfp_id: rfp.rfp_id, text: "Waiting on the buyer", actor_id: "nikki.parker" });
    expect(personNextStep(row())).not.toBeNull();
    db.update(rfp_opportunities).set({ next_action: "Confirm the plan" }).run();
    expect(personNextStep(row())).toBeNull();
    expect(setNextStep(db, { rfp_id: rfp.rfp_id, text: null, actor_id: "nikki.parker" }).ok).toBe(false);
  });

  it("refuses an empty line, a long one, a sent RFP, and no person", () => {
    const { db, rfp } = seed();
    expect(setNextStep(db, { rfp_id: rfp.rfp_id, text: "  ", actor_id: "n.p" }).ok).toBe(false);
    expect(setNextStep(db, { rfp_id: rfp.rfp_id, text: "x".repeat(161), actor_id: "n.p" }).ok).toBe(false);
    expect(setNextStep(db, { rfp_id: rfp.rfp_id, text: "Call", actor_id: " " }).ok).toBe(false);
    db.update(rfp_opportunities).set({ lifecycle_state: "submitted" }).run();
    expect(setNextStep(db, { rfp_id: rfp.rfp_id, text: "Call", actor_id: "n.p" }).ok).toBe(false);
  });

  it("holds over Today's top act on the RFP list, with who set it", () => {
    const { db, rfp } = seed();
    const acts = openActs(db, "nobody", NOW);
    setNextStep(db, { rfp_id: rfp.rfp_id, text: "Waiting on the buyer's addendum", actor_id: "nikki.parker" });
    expect(portfolioRows(db, NOW, acts).find((r) => r.rfp_id === rfp.rfp_id)).toMatchObject({ next_action: "Waiting on the buyer's addendum", next_action_href: null, next_step_by: "Nikki Parker" });
  });
});
