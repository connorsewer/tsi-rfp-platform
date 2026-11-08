import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import { practice_rfps, requirements, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { addRequirement, splitRow } from "./edit";
import { applyOrderFix, changedOutputs, planOrderFix, REORDERED, undoOrderFix } from "./order-fix";
import { OPERATOR, orderFixReport } from "./order-fix-report";
import { inDocumentOrder } from "./outline";
import { touchedRequirementIds } from "./reread";

const SCRIPT = { actor_type: "system" as const, actor_id: "Signet" };

/** D-429 part 1 on an RFP with no headings whose stored order is not the list's: Q1, Q10, a row with no number, Q2. */
function setup(name = "Corvallis Collections", state = "drafting", rows: Array<[number, string | null, string]> = [
  [0, "Q1", "Describe your firm."],
  [1, "Q10", "Describe your reports."],
  [2, null, "A note a reader cut off Q10."],
  [3, "Q2", "Describe your staff."],
]) {
  const db = openDb(":memory:");
  const rfp = db.insert(rfp_opportunities).values({ rfp_name: name, issuer_name: "City", lifecycle_state: state as "drafting" }).returning().get();
  for (const [ordinal, label, text] of rows) db.insert(requirements).values({ rfp_id: rfp.rfp_id, ordinal, requirement_text: text, normalized_requirement: text, category: "general", kind: "question", mandatory_level: "mandatory", source_label: label }).run();
  return { db, rfp_id: rfp.rfp_id };
}

const order = (db: Db, rfp_id: string) => inDocumentOrder(db, rfp_id, { removed: true }).map((r) => r.source_label ?? r.requirement_text.slice(0, 6));
const ordinals = (db: Db, rfp_id: string) => inDocumentOrder(db, rfp_id, { removed: true }).map((r) => r.ordinal);
const unique = (db: Db, rfp_id: string) => new Set(ordinals(db, rfp_id)).size === ordinals(db, rfp_id).length;

describe("D-429 order fix", () => {
  it("sets the stored order to the list's, a row with no number staying after the row it follows, each row its own number", () => {
    const { db, rfp_id } = setup();
    const plan = planOrderFix(db);
    expect(plan.rfps).toHaveLength(1);
    expect(plan.rfps[0].moved).toBe(3);
    // A dry run writes nothing.
    expect(order(db, rfp_id)).toEqual(["Q1", "Q10", "A note", "Q2"]);
    expect(changedOutputs(plan.rfps[0])).toMatchObject({ word: true });
    expect(applyOrderFix(db, plan, SCRIPT)).toEqual({ written: ["Corvallis Collections"], changed_since: [] });
    expect(order(db, rfp_id)).toEqual(["Q1", "Q2", "Q10", "A note"]);
    // Rows already in place keep their number; the rest move only as far as needed.
    expect(ordinals(db, rfp_id)).toEqual([0, 3, 4, 5]);
    expect(db.select().from(workflow_events).where(eq(workflow_events.event_type, REORDERED)).all()).toHaveLength(1);
    // A second run finds nothing to do.
    expect(planOrderFix(db).rfps).toHaveLength(0);
  });

  it("gives rows that share a number their own, even when the order is already right", () => {
    const { db, rfp_id } = setup("Shared", "drafting", [
      [0, "1", "One."],
      [0, "2", "Two."],
      [1, "3", "Three."],
    ]);
    const plan = planOrderFix(db);
    applyOrderFix(db, plan, SCRIPT);
    expect(order(db, rfp_id)).toEqual(["1", "2", "3"]);
    expect(unique(db, rfp_id)).toBe(true);
  });

  it("counts a row with no number as renamed only when the number above it changes (D-433)", () => {
    // Two rows sharing a place ("#1a" before D-433) keep their names: nothing numbered moves above them.
    const shared = setup("Shared names", "drafting", [
      [0, null, "First, no number."],
      [0, null, "Second, no number."],
      [1, "Q1", "One."],
    ]);
    expect(planOrderFix(shared.db).rfps[0]?.renamed ?? []).toEqual([]);
    // The fix carries a row with no number with the numbered row before it, so "10 · Q1" stays "10 · Q1".
    const moved = setup("Moved", "drafting", [
      [0, "1", "One."],
      [1, "10", "Ten."],
      [2, null, "No number, after ten today."],
      [3, "2", "Two."],
    ]);
    expect(planOrderFix(moved.db).rfps[0].renamed).toEqual([]);
  });

  it("puts the numbers back with --undo, only for rows nobody renumbered since", () => {
    const { db, rfp_id } = setup();
    applyOrderFix(db, planOrderFix(db), SCRIPT);
    expect(undoOrderFix(db, rfp_id, SCRIPT)).toEqual({ back: 2, changed_since: 0 });
    expect(order(db, rfp_id)).toEqual(["Q1", "Q10", "A note", "Q2"]);
    expect(ordinals(db, rfp_id)).toEqual([0, 1, 2, 3]);
    // The undo is the last change, so a second undo has nothing to put back.
    expect(undoOrderFix(db, rfp_id, SCRIPT)).toBeNull();
  });

  it("is not a person's act, so Read again (D-383) still reads every row afresh", () => {
    const { db, rfp_id } = setup();
    applyOrderFix(db, planOrderFix(db), SCRIPT);
    expect(touchedRequirementIds(db, rfp_id).size).toBe(0);
  });

  it("leaves alone RFPs with headings, practice, sent or closed, in review (unless included), and where a person set the order", () => {
    const headed = setup("Headed");
    headed.db.update(requirements).set({ kind: "heading", heading_level: 1 }).where(eq(requirements.source_label, "Q1")).run();
    expect(planOrderFix(headed.db).skipped).toMatchObject([{ reason: "headings" }]);

    const practice = setup("Practice");
    practice.db.insert(practice_rfps).values({ rfp_id: practice.rfp_id, actor_id: "nikki.parker" }).run();
    expect(planOrderFix(practice.db).skipped).toMatchObject([{ reason: "practice" }]);

    expect(planOrderFix(setup("Sent", "submitted").db).skipped).toMatchObject([{ reason: "sent or closed" }]);

    const review = setup("Oakland CC", "final_qa");
    expect(planOrderFix(review.db).skipped).toMatchObject([{ reason: "in review" }]);
    expect(planOrderFix(review.db, { include: ["Oakland CC"] }).rfps).toHaveLength(1);
    expect(planOrderFix(review.db, { include: [review.rfp_id] }).rfps).toHaveLength(1);
    review.db.insert(rfp_opportunities).values({ rfp_name: "Oakland CC", issuer_name: "City", lifecycle_state: "drafting" }).run();
    expect(() => planOrderFix(review.db, { include: ["Oakland CC"] })).toThrow('"Oakland CC" names 2 RFPs. Use its id.');

    const moved = setup("Moved");
    moved.db.insert(workflow_events).values({ rfp_id: moved.rfp_id, event_type: "requirement.moved", actor_type: "user", actor_id: "nikki.parker", correlation_id: "c" }).run();
    expect(planOrderFix(moved.db).skipped).toMatchObject([{ reason: "a person moved rows here" }]);

    const split = setup("Split");
    const row = split.db.select().from(requirements).where(eq(requirements.source_label, "Q10")).get()!;
    expect(splitRow(split.db, { rfp_id: split.rfp_id, requirement_id: row.requirement_id, second_starts: "your reports", first_kind: "question", second_kind: "question", actor_id: "nikki.parker" }).ok).toBe(true);
    expect(planOrderFix(split.db).skipped).toMatchObject([{ reason: "a person split, joined or added rows here" }]);

    const added = setup("Added");
    addRequirement(added.db, { rfp_id: added.rfp_id, actor_id: "nikki.parker", text: "A row added.", mandatory_level: "informational", kind: "boilerplate" });
    expect(planOrderFix(added.db).skipped).toMatchObject([{ reason: "a person split, joined or added rows here" }]);
  });

  it("does not write an RFP whose rows changed after the count", () => {
    const { db, rfp_id } = setup();
    const plan = planOrderFix(db);
    db.update(requirements).set({ ordinal: 9 }).where(eq(requirements.source_label, "Q2")).run();
    expect(applyOrderFix(db, plan, SCRIPT)).toEqual({ written: [], changed_since: ["Corvallis Collections"] });
    expect(order(db, rfp_id)).toEqual(["Q1", "Q10", "A note", "Q2"]);
  });

  it("says it in one plain line per RFP for Connor, a line for Nikki, and ids only in the operator part", () => {
    const { db, rfp_id } = setup();
    const moved = setup("Oakland CC");
    moved.db.insert(workflow_events).values({ rfp_id: moved.rfp_id, event_type: "requirement.moved", actor_type: "user", actor_id: "nikki.parker", correlation_id: "c" }).run();
    const plan = planOrderFix(db);
    plan.skipped.push(...planOrderFix(moved.db).skipped);
    const lines = orderFixReport(plan);
    const op = lines.indexOf(OPERATOR);
    const connor = lines.slice(0, op).join("\n");
    expect(connor).toBe(
      [
        "- Corvallis Collections: The Word response order changes: yes. 3 rows move. Before: Q1, Q10, Q10 · Q1, Q2. After: Q1, Q2, Q10, Q10 · Q1. The list changes once it reads the saved order: yes. Today: Q10 · Q1, Q1, Q2, Q10. Then: Q1, Q2, Q10, Q10 · Q1. Writers are working on this RFP now.",
        "",
        "Left alone:",
        "- Oakland CC: a person moved rows here, so the list will show the order that person set.",
        "",
        "For Nikki:",
        "Nikki, Signet will put the rows of Corvallis Collections in the order the Requirements list shows, so the Requirements list, Draft and the Word response read rows in one order. The Word response order for Corvallis Collections changes. Nothing you typed changes. If anything looks wrong, tell Connor and we put it back.",
        "",
      ].join("\n"),
    );
    // No ids, commands or code words before the operator part.
    expect(connor).not.toContain(rfp_id);
    expect(connor).not.toMatch(/--|ordinal|part 2/);
    // "#N" shows only where a renamed row is named.
    expect(connor.replaceAll("#3 becomes #6", "")).not.toMatch(/#\d/);
    expect(lines.slice(op).join("\n")).toContain(`--undo ${rfp_id}`);
  });
});
