import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import { requirements, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import type { Principal } from "@/lib/actions/principal";
import { answerRows } from "@/lib/write/answers";
import { contractTerms } from "@/lib/write/contract-positions";
import { addRequirement, joinWithNext, splitRow } from "./edit";
import { moveRequirements, TOP_OF_LIST, unmoveRequirements } from "./move";
import { inDocumentOrder } from "./outline";
import { REQUIREMENT_REVERSERS, unsplitRow } from "./requirement-undo";
import { touchedRequirementIds } from "./reread";
import { requirementsView } from "./requirements-view";
import { seedPeople } from "@/test/people";

/**
 * D-429 part 2 on an RFP with no headings, numbered as the walk found it: a split part, a row added under
 * another and a row moved to the top read in the same place on the list, in Draft, in the contract terms
 * and in the Word response (stored order); every row keeps its own number; Undo puts every number back.
 */
const writer: Principal = { person_id: "p-writer", actor_id: "tester.one", role: "writer", via: "button", correlation_id: "c-page" };

function setup(rows: Array<[string | null, string]> = [
  ["1.01", "The proponent must hold the required license. Describe your indemnification terms."],
  ["1.02", "Describe your firm."],
  ["1.10", "Describe your hold harmless terms."],
  ["2.01", "Describe your staff."],
]) {
  const db = openDb(":memory:");
  seedPeople(db, "tester.one");
  const rfp = db.insert(rfp_opportunities).values({ rfp_name: "Walk RFP", issuer_name: "City", lifecycle_state: "drafting" }).returning().get();
  rows.forEach(([label, text], ordinal) =>
    db.insert(requirements).values({ rfp_id: rfp.rfp_id, ordinal, requirement_text: text, normalized_requirement: text, category: "legal", kind: "question", mandatory_level: "mandatory", source_label: label }).run(),
  );
  const id = (label: string) => db.select().from(requirements).where(and(eq(requirements.rfp_id, rfp.rfp_id), eq(requirements.source_label, label))).get()!.requirement_id;
  return { db, rfp_id: rfp.rfp_id, id };
}

const words = (db: Db, id: string) => db.select().from(requirements).where(eq(requirements.requirement_id, id)).get()!.requirement_text.slice(0, 12);
/** The row ids as each place reads them. */
function orders(db: Db, rfp_id: string) {
  const word = inDocumentOrder(db, rfp_id).map((r) => r.requirement_id);
  const questions = new Set(inDocumentOrder(db, rfp_id).filter((r) => r.kind === "question").map((r) => r.requirement_id));
  return {
    word,
    list: requirementsView(db, rfp_id).rows.map((r) => r.id),
    draft: answerRows(db, rfp_id, []).map((a) => a.requirement_id),
    contract: contractTerms(db, rfp_id).map((t) => t.requirement_id),
    questions: word.filter((id) => questions.has(id)),
  };
}
/** Every place reads the same order, and no two rows share a number. */
function oneOrder(db: Db, rfp_id: string) {
  const o = orders(db, rfp_id);
  expect(o.list).toEqual(o.word);
  expect(o.draft).toEqual(o.questions);
  expect(o.contract).toEqual(o.questions.filter((id) => o.contract.includes(id)));
  const ordinals = inDocumentOrder(db, rfp_id, { removed: true }).map((r) => r.ordinal);
  expect(new Set(ordinals).size).toBe(ordinals.length);
  return o.word.map((id) => words(db, id));
}
const stored = (db: Db, rfp_id: string) => inDocumentOrder(db, rfp_id, { removed: true }).map((r) => [r.requirement_id, r.ordinal]);
const lastEvent = (db: Db, type: "requirement.added") => db.select().from(workflow_events).where(eq(workflow_events.event_type, type)).all().at(-1)!;

describe("D-429: one order on an RFP with no headings", () => {
  it("reads 1.10 after 1.02 because the RFP stores it there, and every page agrees", () => {
    const { db, rfp_id } = setup();
    expect(oneOrder(db, rfp_id)).toEqual(["The proponen", "Describe you", "Describe you", "Describe you"]);
    expect(requirementsView(db, rfp_id).rows.map((r) => r.label)).toEqual(["1.01", "1.02", "1.10", "2.01"]);
  });

  it("puts the second part of a split right under 1.01, and Undo puts every number back", () => {
    const { db, rfp_id, id } = setup();
    const before = stored(db, rfp_id);
    const r = splitRow(db, { rfp_id, requirement_id: id("1.01"), second_starts: "Describe your indemnification", first_kind: "question", second_kind: "question", actor_id: "tester.one" });
    expect(r.ok).toBe(true);
    expect(oneOrder(db, rfp_id)).toEqual(["The proponen", "Describe you", "Describe you", "Describe you", "Describe you"]);
    const view = requirementsView(db, rfp_id).rows;
    expect(view.map((x) => x.label)).toEqual(["1.01", "#2", "1.02", "1.10", "2.01"]);
    expect(view[1].text).toMatch(/^Describe your indemnification/);
    // The split part is a contract term, read right after the row it came from.
    expect(contractTerms(db, rfp_id).map((t) => t.label)).toEqual([null, "1.10"]);
    expect(lastEvent(db, "requirement.added").metadata).toMatchObject({ ordinals: [[id("1.02"), 1, 2], [id("1.10"), 2, 3], [id("2.01"), 3, 4]] });

    expect(unsplitRow(db, writer, { rfp_id, batch: r.batch! }).ok).toBe(true);
    expect(stored(db, rfp_id)).toEqual(before);
  });

  it("splits off a first part above the row when the row keeps the second part", () => {
    const { db, rfp_id, id } = setup();
    db.update(requirements).set({ ordinal: 5 }).where(eq(requirements.requirement_id, id("2.01"))).run();
    // The row keeps the second part, so its number goes to the first part: name the rows before the split.
    const [firm, ten] = [id("1.02"), id("1.10")];
    const r = splitRow(db, { rfp_id, requirement_id: firm, at: "Describe ".length, first_kind: "boilerplate", second_kind: "question", actor_id: "tester.one" });
    expect(r.ok).toBe(true);
    expect(requirementsView(db, rfp_id).rows.map((x) => x.text.slice(0, 9))).toEqual(["The propo", "Describe", "your firm", "Describe ", "Describe "]);
    oneOrder(db, rfp_id);
    // Only the rows that had to move did: 2.01 already had room.
    expect(lastEvent(db, "requirement.added").metadata).toMatchObject({ ordinals: [[firm, 1, 2], [ten, 2, 3]] });
  });

  it("joins the split part back with Join with next, the row the list shows next", () => {
    const { db, rfp_id, id } = setup();
    splitRow(db, { rfp_id, requirement_id: id("1.01"), second_starts: "Describe your indemnification", first_kind: "question", second_kind: "question", actor_id: "tester.one" });
    const next = requirementsView(db, rfp_id).rows[1].id;
    expect(joinWithNext(db, { rfp_id, requirement_id: id("1.01"), next_id: next, actor_id: "tester.one" }).ok).toBe(true);
    expect(requirementsView(db, rfp_id).rows.map((x) => x.label)).toEqual(["1.01", "1.02", "1.10", "2.01"]);
    oneOrder(db, rfp_id);
  });

  it("adds a row under 1.01 right under it, and Undo puts every number back", () => {
    const { db, rfp_id, id } = setup();
    const before = stored(db, rfp_id);
    const r = addRequirement(db, { rfp_id, actor_id: "tester.one", text: "A row added under 1.01.", mandatory_level: "mandatory", kind: "question", after: id("1.01") });
    expect(r.ok).toBe(true);
    expect(requirementsView(db, rfp_id).rows.map((x) => x.label)).toEqual(["1.01", "#2", "1.02", "1.10", "2.01"]);
    oneOrder(db, rfp_id);
    const added = lastEvent(db, "requirement.added");
    expect(REQUIREMENT_REVERSERS["requirement.added"](db, added, { principal: writer, undoes_turn: "c-add" })).toEqual({ ok: true });
    expect(stored(db, rfp_id)).toEqual(before);
  });

  it("counts the split part and a row added below as a person's, so Read again keeps them (D-383)", () => {
    const { db, rfp_id, id } = setup();
    splitRow(db, { rfp_id, requirement_id: id("1.01"), second_starts: "Describe your indemnification", first_kind: "question", second_kind: "question", actor_id: "tester.one" });
    const added = addRequirement(db, { rfp_id, actor_id: "tester.one", text: "A row added under 2.01.", mandatory_level: "mandatory", kind: "question", after: id("2.01") });
    const touched = touchedRequirementIds(db, rfp_id);
    const part = requirementsView(db, rfp_id).rows[1].id;
    expect([touched.has(id("1.01")), touched.has(part), touched.has(added.requirement_id!), touched.has(id("1.02"))]).toEqual([true, true, true, false]);
  });

  it("adds a row typed with the RFP's number where that number falls, and at the top", () => {
    const { db, rfp_id } = setup();
    addRequirement(db, { rfp_id, actor_id: "tester.one", text: "Missed.", label: "1.03", mandatory_level: "mandatory", kind: "question" });
    addRequirement(db, { rfp_id, actor_id: "tester.one", text: "First of all.", label: "0.5", mandatory_level: "mandatory", kind: "question" });
    expect(requirementsView(db, rfp_id).rows.map((x) => x.label)).toEqual(["0.5", "1.01", "1.02", "1.03", "1.10", "2.01"]);
    expect(Math.min(...inDocumentOrder(db, rfp_id).map((r) => r.ordinal))).toBe(0);
    oneOrder(db, rfp_id);
  });

  it("keeps a row moved to the top at the top, and Undo of the move puts it back", () => {
    const { db, rfp_id, id } = setup();
    const before = stored(db, rfp_id);
    const r = moveRequirements(db, { rfp_id, requirement_ids: [id("2.01")], under: TOP_OF_LIST, actor_id: "tester.one" });
    expect(r.ok).toBe(true);
    expect(requirementsView(db, rfp_id).rows.map((x) => x.label)).toEqual(["2.01", "1.01", "1.02", "1.10"]);
    oneOrder(db, rfp_id);
    expect(unmoveRequirements(db, writer, { rfp_id, batch: r.batch! }).ok).toBe(true);
    expect(stored(db, rfp_id)).toEqual(before);
  });

  it("puts a row with no number in Draft's section of the row above it, and in Other before any number", () => {
    const { db, rfp_id, id } = setup([
      [null, "A note before any number."],
      ["1.01", "Describe your firm."],
      ["2.01", "Describe your staff."],
    ]);
    addRequirement(db, { rfp_id, actor_id: "tester.one", text: "A question added under 2.01.", mandatory_level: "mandatory", kind: "question", after: id("2.01") });
    expect(answerRows(db, rfp_id, []).map((a) => [a.label, a.section])).toEqual([
      ["#1", "Other"],
      ["1.01", "Section 1"],
      ["2.01", "Section 2"],
      ["#4", "Section 2"],
    ]);
  });

  it("says in the toast how many rows below get a new # name, and Undo says they have them back", () => {
    const { db, rfp_id } = setup([
      [null, "First."],
      [null, "Second."],
      [null, "Third."],
    ]);
    const [first, , third] = inDocumentOrder(db, rfp_id);
    const added = addRequirement(db, { rfp_id, actor_id: "tester.one", text: "Added under the first.", mandatory_level: "mandatory", kind: "question", after: first.requirement_id });
    expect(added.message).toBe("Question added. 2 other rows now have new # names.");
    const moved = moveRequirements(db, { rfp_id, requirement_ids: [third.requirement_id], under: TOP_OF_LIST, actor_id: "tester.one" });
    expect(moved.message).toMatch(/ 3 other rows now have new # names\.$/);
    expect(unmoveRequirements(db, writer, { rfp_id, batch: moved.batch! }).message).toBe("The rows are back where they were. 3 rows have their # names back.");
  });

  it("splits a row with no number and says 1 row below gets a new # name; Undo gives it back", () => {
    const { db, rfp_id } = setup([
      [null, "First part. Second part."],
      [null, "Next row."],
    ]);
    const [row] = inDocumentOrder(db, rfp_id);
    const r = splitRow(db, { rfp_id, requirement_id: row.requirement_id, second_starts: "Second part", first_kind: "question", second_kind: "question", actor_id: "tester.one" });
    expect(r.message).toMatch(/ 1 other row now has a new # name\.$/);
    expect(unsplitRow(db, writer, { rfp_id, batch: r.batch! }).message).toBe("#1 is one row again. 1 row has its # name back.");
  });

  it("puts back an add made before D-429 by the number it moved rows down from", () => {
    const { db, rfp_id, id } = setup();
    const row = db.insert(requirements).values({ rfp_id, ordinal: 1, requirement_text: "Old add.", normalized_requirement: "Old add.", category: "general", kind: "question", mandatory_level: "mandatory", status: "confirmed" }).returning().get();
    db.update(requirements).set({ ordinal: 2 }).where(eq(requirements.requirement_id, id("1.02"))).run();
    db.update(requirements).set({ ordinal: 3 }).where(eq(requirements.requirement_id, id("1.10"))).run();
    db.update(requirements).set({ ordinal: 4 }).where(eq(requirements.requirement_id, id("2.01"))).run();
    const e = db.insert(workflow_events).values({ rfp_id, event_type: "requirement.added", actor_type: "user", actor_id: "tester.one", correlation_id: "c-old", related_object_type: "requirement", related_object_id: row.requirement_id, metadata: { shifted_from: 1, row } }).returning().get();
    expect(REQUIREMENT_REVERSERS["requirement.added"](db, e, { principal: writer, undoes_turn: "c-old" })).toEqual({ ok: true });
    expect(inDocumentOrder(db, rfp_id).map((r) => r.ordinal)).toEqual([0, 1, 2, 3]);
  });
});
