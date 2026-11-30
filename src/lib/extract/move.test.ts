import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import { requirement_gates, requirements, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import type { Principal } from "@/lib/actions/principal";
import { outlineFor } from "@/lib/write/answers";
import { moveRequirements, planMove, TOP_OF_LIST, unmoveRequirements } from "./move";
import { inDocumentOrder, REMOVED_STATUS } from "./outline";

/** D-313: rows moved under a heading earlier or later in the list, and taken back from the toast. Undo this turn is held in `ask/undo.test.ts`. */
function setup() {
  const db = openDb(":memory:");
  const rfp = db.insert(rfp_opportunities).values({ rfp_name: "Oakland CC", issuer_name: "Oakland Community College", lifecycle_state: "decision_pending" }).returning().get();
  const row = (ordinal: number, text: string, kind: string, label: string | null, level: number | null = null) =>
    db.insert(requirements).values({ rfp_id: rfp.rfp_id, ordinal, requirement_text: text, normalized_requirement: text, category: "general", kind: kind as "question", heading_level: level, mandatory_level: "mandatory", source_label: label, source_reference_ids: [`ref-${ordinal}`] }).returning().get();
  const specs = row(0, "Project Specifications", "heading", "5.0", 1);
  const quals = row(1, "Agency Qualifications", "heading", "1", 3);
  const experience = row(2, "Describe the agency's experience.", "question", null);
  const method = row(3, "Collection Methodology", "heading", "2", 3);
  const process = row(4, "Describe the standard collection process.", "question", null);
  const format = row(5, "Proposal Submission Format", "heading", "10.0", 1);
  const intro = row(6, "Company Introduction", "heading", "1.0", 1);
  const introQ = row(7, "Introduce the company.", "question", "A");
  const answers = row(8, "Answers to Detailed Questions", "heading", "2.0", 1);
  const training = row(9, "Training and Implementation", "heading", "3.0", 1);
  const trainingQ = row(10, "Describe training.", "question", "C");
  const gone = row(11, "A row someone removed.", "question", null);
  db.update(requirements).set({ status: REMOVED_STATUS, kind: "boilerplate" }).where(eq(requirements.requirement_id, gone.requirement_id)).run();
  return { db, rfp_id: rfp.rfp_id, specs, quals, experience, method, process, format, intro, introQ, answers, training, trainingQ };
}

const order = (db: Db, rfp_id: string) => inDocumentOrder(db, rfp_id).map((r) => r.source_label ?? r.requirement_text);
const level = (db: Db, id: string) => db.select().from(requirements).where(eq(requirements.requirement_id, id)).get()?.heading_level;
const nikki: Principal = { person_id: "p-nikki", actor_id: "nikki.parker", role: "writer", via: "button", correlation_id: "c-page" };
const ids = (...rows: Array<{ requirement_id: string }>) => rows.map((r) => r.requirement_id);

describe("moveRequirements", () => {
  it("moves 5.C's rows down under Section 10's 2.0, in the order they read, keeping their words, labels, citations and gates", () => {
    const s = setup();
    db_gate(s.db, s.rfp_id, s.experience.requirement_id);
    const r = moveRequirements(s.db, { rfp_id: s.rfp_id, requirement_ids: ids(s.process, s.quals, s.method, s.experience), under: s.answers.requirement_id, actor_id: "nikki.parker" });
    expect(r).toMatchObject({ ok: true, message: "4 rows moved under 2.0 Answers to Detailed Questions." });
    expect(order(s.db, s.rfp_id)).toEqual(["5.0", "10.0", "1.0", "A", "2.0", "1", "Describe the agency's experience.", "2", "Describe the standard collection process.", "3.0", "C"]);
    const outline = outlineFor(s.db, s.rfp_id);
    expect(outline.section(s.experience)).toBe("Answers to Detailed Questions");
    expect(outline.subsection(s.experience)).toBe("1 Agency Qualifications");
    const kept = s.db.select().from(requirements).where(eq(requirements.requirement_id, s.experience.requirement_id)).get()!;
    expect(kept).toMatchObject({ requirement_text: s.experience.requirement_text, source_reference_ids: ["ref-2"], kind: "question" });
    expect(s.db.select().from(requirement_gates).all()).toHaveLength(1);
    // The rows before keep their numbers; only the rows after the heading's section renumber, and the removed row keeps its place last.
    expect(s.db.select().from(requirements).where(eq(requirements.requirement_id, s.format.requirement_id)).get()?.ordinal).toBe(5);
    expect(inDocumentOrder(s.db, s.rfp_id).at(-1)?.requirement_id).toBe(s.trainingQ.requirement_id);
    const events = s.db.select().from(workflow_events).all();
    expect(events.map((e) => [e.event_type, e.related_object_id, e.correlation_id])).toEqual([["requirement.moved", s.answers.requirement_id, r.batch]]);
  });

  it("moves a row up under an earlier heading, renumbering only as far as it must", () => {
    const s = setup();
    const r = moveRequirements(s.db, { rfp_id: s.rfp_id, requirement_ids: ids(s.trainingQ), under: s.specs.requirement_id, actor_id: "nikki.parker" });
    expect(r.message).toBe("C moved under 5.0 Project Specifications.");
    expect(order(s.db, s.rfp_id)).toEqual(["5.0", "1", "Describe the agency's experience.", "2", "Describe the standard collection process.", "C", "10.0", "1.0", "A", "2.0", "3.0"]);
    // Under 5.0's section, past its level 3 headings: the move puts it at the end, where the last one still holds it.
    expect(outlineFor(s.db, s.rfp_id).section(s.trainingQ)).toBe("Project Specifications");
  });

  it("sets a moved heading one level under the heading, keeping the levels among the moved headings, so it nests there", () => {
    const s = setup();
    const r = moveRequirements(s.db, { rfp_id: s.rfp_id, requirement_ids: ids(s.intro, s.introQ, s.answers), under: s.format.requirement_id, actor_id: "nikki.parker" });
    expect(r.ok).toBe(true);
    expect([level(s.db, s.intro.requirement_id), level(s.db, s.answers.requirement_id)]).toEqual([2, 2]);
    expect(outlineFor(s.db, s.rfp_id).section(s.introQ)).toBe("Proposal Submission Format");
    expect(order(s.db, s.rfp_id)).toEqual(["5.0", "1", "Describe the agency's experience.", "2", "Describe the standard collection process.", "10.0", "1.0", "A", "2.0", "3.0", "C"]);
  });

  it("refuses, in a sentence, what it cannot do, changing nothing", () => {
    const s = setup();
    const move = (rows: string[], under: string) => moveRequirements(s.db, { rfp_id: s.rfp_id, requirement_ids: rows, under, actor_id: "nikki.parker" }).message;
    expect(move([], s.answers.requirement_id)).toBe("Choose the rows to move first.");
    expect(move(ids(s.experience), s.introQ.requirement_id)).toBe("Rows move under a heading. Choose a heading.");
    expect(move(ids(s.answers, s.experience), s.answers.requirement_id)).toBe("A heading cannot move under itself. Clear its tick, or choose another heading.");
    expect(move(ids(s.trainingQ), s.training.requirement_id)).toBe("C is already at the end of 3.0 Training and Implementation.");
    expect(move(["nope"], s.answers.requirement_id)).toBe("One of those rows is gone. Reload the page and try again.");
    s.db.update(requirements).set({ heading_level: 4 }).where(eq(requirements.requirement_id, s.training.requirement_id)).run();
    expect(move(ids(s.intro), s.training.requirement_id)).toBe("3.0 Training and Implementation is a level 4 heading, the deepest there is, so a heading cannot go under it. Choose \"After the section\" to keep the level, or choose a heading at level 1, 2 or 3.");
    // 5.0 holds 1 Agency Qualifications at level 3: under a level 3 heading the pair would need levels 4 and 6.
    expect(move(ids(s.specs, s.quals), s.method.requirement_id)).toBe('2 Collection Methodology is in the section of 5.0 Project Specifications, which moves with it. Choose a heading outside it, or choose "Move only the heading".');
    s.db.update(requirements).set({ heading_level: 3 }).where(eq(requirements.requirement_id, s.answers.requirement_id)).run();
    expect(move(ids(s.specs, s.quals), s.answers.requirement_id)).toBe('1 Agency Qualifications would be level 6, and Signet has 4 heading levels. Choose "After the section" to keep the levels, or choose a heading at a higher level.')
    // Moving the headings alone (D-313's move) still refuses a heading under one it holds.
    expect(moveRequirements(s.db, { rfp_id: s.rfp_id, requirement_ids: ids(s.specs, s.quals), under: s.method.requirement_id, with_rows: false, actor_id: "nikki.parker" }).message).toBe("2 Collection Methodology sits under 5.0 Project Specifications, which you picked. A heading cannot move under its own rows. Choose a heading outside it.");
    expect(s.db.select().from(workflow_events).all()).toHaveLength(0);
    expect(planMove(s.db, { rfp_id: s.rfp_id, requirement_ids: ids(s.experience), under: s.answers.requirement_id })).toMatchObject({ moved: [{ requirement_id: s.experience.requirement_id }] });
  });

  it("is taken back from the page's toast, once, until the list changes around the rows", () => {
    const s = setup();
    const before = order(s.db, s.rfp_id);
    const r = moveRequirements(s.db, { rfp_id: s.rfp_id, requirement_ids: ids(s.intro, s.introQ), under: s.answers.requirement_id, actor_id: "nikki.parker" });
    expect(level(s.db, s.intro.requirement_id)).toBe(2);
    expect(unmoveRequirements(s.db, nikki, { rfp_id: s.rfp_id, batch: r.batch! })).toEqual({ ok: true, message: "The rows are back where they were." });
    expect(order(s.db, s.rfp_id)).toEqual(before);
    expect(level(s.db, s.intro.requirement_id)).toBe(1);
    expect(unmoveRequirements(s.db, nikki, { rfp_id: s.rfp_id, batch: r.batch! }).message).toBe("That move is already undone.");
    const undo = s.db.select().from(workflow_events).all().at(-1)!;
    expect(undo).toMatchObject({ event_type: "requirement.moved", actor_id: "nikki.parker" });
    expect(undo.metadata).toMatchObject({ undo: true, reverses_type: "requirement.moved" });

    const again = moveRequirements(s.db, { rfp_id: s.rfp_id, requirement_ids: ids(s.trainingQ), under: s.specs.requirement_id, actor_id: "nikki.parker" });
    moveRequirements(s.db, { rfp_id: s.rfp_id, requirement_ids: ids(s.trainingQ), under: s.answers.requirement_id, actor_id: "nikki.parker" });
    expect(unmoveRequirements(s.db, nikki, { rfp_id: s.rfp_id, batch: again.batch! })).toEqual({ ok: false, message: "The list has changed around those rows since, so they stay where they are now." });
  });

  it("isn't taken back once a row is added beside the moved ones, and puts back a heading with no level stored", () => {
    const s = setup();
    s.db.update(requirements).set({ heading_level: null }).where(eq(requirements.requirement_id, s.intro.requirement_id)).run();
    const r = moveRequirements(s.db, { rfp_id: s.rfp_id, requirement_ids: ids(s.intro, s.introQ), under: s.answers.requirement_id, actor_id: "nikki.parker" });
    expect(unmoveRequirements(s.db, nikki, { rfp_id: s.rfp_id, batch: r.batch! }).ok).toBe(true);
    expect(level(s.db, s.intro.requirement_id)).toBeNull();

    const r2 = moveRequirements(s.db, { rfp_id: s.rfp_id, requirement_ids: ids(s.trainingQ), under: s.specs.requirement_id, actor_id: "nikki.parker" });
    // Added below the moved row: it shares its ordinal, so no moved row's ordinal changes, but the list does.
    const moved = s.db.select().from(requirements).where(eq(requirements.requirement_id, s.trainingQ.requirement_id)).get()!;
    s.db.insert(requirements).values({ rfp_id: s.rfp_id, ordinal: moved.ordinal, requirement_text: "Added below.", normalized_requirement: "Added below.", category: "general", kind: "question", mandatory_level: "mandatory", source_reference_ids: [] }).run();
    expect(unmoveRequirements(s.db, nikki, { rfp_id: s.rfp_id, batch: r2.batch! }).message).toBe("The list has changed around those rows since, so they stay where they are now.");
  });
});

describe("moving rows to the top of the list (D-349)", () => {
  it("puts rows before the first row, in the order they read, with no number below #1, and Undo puts them back", () => {
    const s = setup();
    const r = moveRequirements(s.db, { rfp_id: s.rfp_id, requirement_ids: ids(s.trainingQ, s.introQ), under: TOP_OF_LIST, actor_id: "nikki.parker" });
    expect(r).toMatchObject({ ok: true, message: "2 rows moved to the top of the list." });
    expect(order(s.db, s.rfp_id)).toEqual(["A", "C", "5.0", "1", "Describe the agency's experience.", "2", "Describe the standard collection process.", "10.0", "1.0", "2.0", "3.0"]);
    // The moved rows take 0 and 1; the rows after them move down only as far as they must.
    expect(inDocumentOrder(s.db, s.rfp_id).map((r) => r.ordinal)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    const e = s.db.select().from(workflow_events).get()!;
    expect(e.metadata).toMatchObject({ under: TOP_OF_LIST, moved: ids(s.introQ, s.trainingQ), levels: [] });
    expect(unmoveRequirements(s.db, nikki, { rfp_id: s.rfp_id, batch: r.batch! }).ok).toBe(true);
    expect(order(s.db, s.rfp_id)[0]).toBe("5.0");
  });

  it("keeps a heading's level when it moves to the top, and says when the rows are already there", () => {
    const s = setup();
    expect(moveRequirements(s.db, { rfp_id: s.rfp_id, requirement_ids: ids(s.intro, s.introQ), under: TOP_OF_LIST, actor_id: "nikki.parker" }).ok).toBe(true);
    expect(level(s.db, s.intro.requirement_id)).toBe(1);
    expect(order(s.db, s.rfp_id).slice(0, 3)).toEqual(["1.0", "A", "5.0"]);
    expect(planMove(s.db, { rfp_id: s.rfp_id, requirement_ids: ids(s.intro), under: TOP_OF_LIST })).toBe("1.0 Company Introduction and its 1 row are already at the top of the list.");
  });
});

function db_gate(db: Db, rfp_id: string, requirement_id: string) {
  db.insert(requirement_gates).values({ rfp_id, requirement_id, gate_category: "insurance", system_classification: "unresolved", system_rationale: "Marked by a person.", confidence: 0 }).run();
}
