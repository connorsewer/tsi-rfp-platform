import { eq, sql } from "drizzle-orm";
import { viaOf } from "@/lib/actions/events";
import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import { department_asks, departments, document_chunks, package_items, portal_checklists, proposed_changes, required_artifacts, requirement_gates, requirements, response_items, rfp_opportunities, sme_questions, workflow_events } from "@/lib/domain/schema";
import { decideGate } from "./gates";
import { addRequiredArtifact, addRequirement, changeRequirementKinds, changeRequirementLevels, editRequirement, removeRequiredArtifact, removeRequirement } from "./edit";
import { decomposeRequirements } from "./requirements";
import { reverserOf } from "@/lib/actions/reversers";
import { heldByGuess } from "@/lib/draft/guess-hold";
import { putBackPreview } from "@/lib/draft/take-back";
import { requirementsView } from "./requirements-view";
import { classified, createExtractStubGateway, passageClass } from "./stub-gateway";

function setup() {
  const db = openDb(":memory:");
  const rfp = db
    .insert(rfp_opportunities)
    .values({ rfp_name: "Edit test", issuer_name: "Issuer", package_completeness_state: "complete_attested", lifecycle_state: "package_ready" })
    .returning()
    .get();
  db.insert(portal_checklists).values({ rfp_id: rfp.rfp_id, package_complete: true, attested_by: "nikki.parker" }).run();
  return { db, rfp_id: rfp.rfp_id };
}

function withPackage(db: Db, rfp_id: string) {
  const item = db
    .insert(package_items)
    .values({ rfp_id, source_type: "portal_download", original_filename: "Solicitation.pdf", normalized_display_name: "Solicitation", captured_by: "tester", storage_reference: "unused", document_type: "solicitation" })
    .returning()
    .get();
  db.insert(document_chunks).values({ package_item_id: item.package_item_id, rfp_id, ordinal: 0, locator_type: "page", locator_value: "page 1", text: "3.1 Describe your approach.", char_count: 27 }).run();
}

/** The read of withPackage's one passage ("3.1 Describe your approach."): a question, and the forms it names. */
const decomposed = (_text: string, artifacts: string[] = []) =>
  createExtractStubGateway({ outputs: { "AI-TASK-036": classified([passageClass("P1")], artifacts.map((name) => ({ name, passages: ["P1"] }))) } });

const events = (db: Db, type: string) => db.select().from(workflow_events).all().filter((e) => e.event_type === type);

describe("addRequirement", () => {
  it("adds a question with its label and level, confirmed, under the person's name", () => {
    const { db, rfp_id } = setup();
    const r = addRequirement(db, { rfp_id, actor_id: "nikki.parker", text: " Describe your disaster recovery plan. ", label: "4.7", mandatory_level: "scored", kind: "question" });
    expect(r.ok).toBe(true);
    const row = db.select().from(requirements).where(eq(requirements.requirement_id, r.requirement_id!)).get()!;
    expect(row).toMatchObject({ requirement_text: "Describe your disaster recovery plan.", source_label: "4.7", mandatory_level: "scored", kind: "question", status: "confirmed", ai_run_id: null });
    expect(events(db, "requirement.added")).toHaveLength(1);
    expect(events(db, "requirement.added")[0]).toMatchObject({ actor_id: "nikki.parker", actor_type: "user", related_object_id: row.requirement_id });
  });

  it("refuses empty text, an unknown level or kind, and no actor", () => {
    const { db, rfp_id } = setup();
    expect(addRequirement(db, { rfp_id, actor_id: "a.b", text: "  ", mandatory_level: "mandatory", kind: "question" }).ok).toBe(false);
    expect(addRequirement(db, { rfp_id, actor_id: "a.b", text: "Q", mandatory_level: "vital", kind: "question" }).ok).toBe(false);
    expect(addRequirement(db, { rfp_id, actor_id: "a.b", text: "Q", mandatory_level: "mandatory", kind: "essay" }).ok).toBe(false);
    expect(addRequirement(db, { rfp_id, actor_id: "", text: "Q", mandatory_level: "mandatory", kind: "question" }).ok).toBe(false);
    expect(db.select().from(requirements).all()).toHaveLength(0);
  });
});

describe("editRequirement", () => {
  // D-209: the reader's details, corrected with the words.
  it("sets the category, answer type, limits, weight and answer cell, and leaves out what it isn't given", () => {
    const { db, rfp_id } = setup();
    const { requirement_id } = addRequirement(db, { rfp_id, actor_id: "a.b", text: "Describe your approach.", label: "3.1", mandatory_level: "mandatory", kind: "question" });
    const base = { rfp_id, requirement_id: requirement_id!, actor_id: "nikki.parker", text: "Describe your approach.", label: "3.1", mandatory_level: "mandatory", kind: "question" };
    const r = editRequirement(db, { ...base, category: "security", response_type: "yes_no", character_limit: 2000, page_limit: 2, evaluation_weight: 15, answer_sheet: "Tab B", answer_cell: "c14" });
    expect(r.ok).toBe(true);
    const row = db.select().from(requirements).where(eq(requirements.requirement_id, requirement_id!)).get()!;
    expect(row).toMatchObject({ category: "security", response_type: "yes_no", character_limit: 2000, page_limit: 2, evaluation_weight: 15, answer_slot: { sheet: "Tab B", cell: "C14" } });
    const [e] = events(db, "requirement.edited");
    expect(e.metadata).toMatchObject({ before: { category: "general", character_limit: null }, after: { category: "security", character_limit: 2000 } });
    // Left out or null, a detail stays; 0 takes a limit off.
    expect(editRequirement(db, { ...base, character_limit: 0, page_limit: null }).ok).toBe(true);
    expect(db.select().from(requirements).where(eq(requirements.requirement_id, requirement_id!)).get()).toMatchObject({ category: "security", character_limit: null, page_limit: 2 });
  });

  it("refuses a category off the list, a bad limit and a cell without its sheet", () => {
    const { db, rfp_id } = setup();
    const { requirement_id } = addRequirement(db, { rfp_id, actor_id: "a.b", text: "Describe it.", mandatory_level: "mandatory", kind: "question" });
    const base = { rfp_id, requirement_id: requirement_id!, actor_id: "nikki.parker", text: "Describe it.", mandatory_level: "mandatory", kind: "question" };
    expect(editRequirement(db, { ...base, category: "made_up" }).ok).toBe(false);
    expect(editRequirement(db, { ...base, character_limit: -3 }).ok).toBe(false);
    expect(editRequirement(db, { ...base, evaluation_weight: 140 }).ok).toBe(false);
    expect(editRequirement(db, { ...base, answer_cell: "B4" }).ok).toBe(false);
    expect(editRequirement(db, { ...base, response_type: "essay" }).ok).toBe(false);
    expect(events(db, "requirement.edited")).toHaveLength(0);
  });

  it("saves the fields that changed and keeps the old wording on the event", () => {
    const { db, rfp_id } = setup();
    const { requirement_id } = addRequirement(db, { rfp_id, actor_id: "a.b", text: "Describe your aproach.", label: "3.1", mandatory_level: "unknown", kind: "question" });
    const r = editRequirement(db, { rfp_id, requirement_id: requirement_id!, actor_id: "nikki.parker", text: "Describe your approach.", label: "3.1", mandatory_level: "mandatory", kind: "question" });
    expect(r.ok).toBe(true);
    const row = db.select().from(requirements).where(eq(requirements.requirement_id, requirement_id!)).get()!;
    expect(row).toMatchObject({ requirement_text: "Describe your approach.", normalized_requirement: "Describe your approach.", mandatory_level: "mandatory" });
    const [e] = events(db, "requirement.edited");
    expect(e.metadata).toMatchObject({ changed: ["requirement_text", "mandatory_level"], before: { requirement_text: "Describe your aproach." } });
  });

  it("records nothing when nothing changed", () => {
    const { db, rfp_id } = setup();
    const { requirement_id } = addRequirement(db, { rfp_id, actor_id: "a.b", text: "Q one.", mandatory_level: "mandatory", kind: "question" });
    // A press that changes nothing says so, and refuses, rather than reading as saved.
    expect(editRequirement(db, { rfp_id, requirement_id: requirement_id!, actor_id: "a.b", text: "Q one.", mandatory_level: "mandatory", kind: "question" })).toEqual({ ok: false, message: "Nothing changed: it already reads that way." });
    expect(events(db, "requirement.edited")).toHaveLength(0);
  });

  it("won't turn a question with a draft into an instruction", () => {
    const { db, rfp_id } = setup();
    const { requirement_id } = addRequirement(db, { rfp_id, actor_id: "a.b", text: "Q one.", mandatory_level: "mandatory", kind: "question" });
    db.insert(response_items).values({ rfp_id, requirement_id: requirement_id!, response_text: "Draft.", edited_by: "a.b" }).run();
    const r = editRequirement(db, { rfp_id, requirement_id: requirement_id!, actor_id: "a.b", text: "Q one.", mandatory_level: "mandatory", kind: "instruction" });
    expect(r).toEqual({ ok: false, message: "It has a draft answer, so it has to stay a question." });
  });

  it("survives a re-run of extraction: the replaced wording isn't added back", async () => {
    const { db, rfp_id } = setup();
    withPackage(db, rfp_id);
    await decomposeRequirements(db, decomposed("Describe your aproach."), rfp_id, "c1");
    const [row] = db.select().from(requirements).all();
    editRequirement(db, { rfp_id, requirement_id: row.requirement_id, actor_id: "a.b", text: "Describe your approach to collections.", label: "3.1", mandatory_level: "mandatory", kind: "question" });
    const again = await decomposeRequirements(db, decomposed("Describe your aproach."), rfp_id, "c2");
    expect(again.requirements_written).toBe(0);
    expect(db.select({ t: requirements.requirement_text }).from(requirements).all()).toEqual([{ t: "Describe your approach to collections." }]);
  });
});

describe("a row the two reads disagree on (parsing step 2)", () => {
  const marked = (db: Db, rfp_id: string) => {
    const { requirement_id } = addRequirement(db, { rfp_id, actor_id: "a.b", text: "Vendor acknowledges the conditions.", label: "1.1.1", mandatory_level: "mandatory", kind: "question" });
    db.update(requirements).set({ second_read_kind: "instruction" }).where(eq(requirements.requirement_id, requirement_id!)).run();
    return requirement_id!;
  };
  const row = (db: Db, id: string) => db.select().from(requirements).where(eq(requirements.requirement_id, id)).get()!;

  it("is settled when a person saves it, even unchanged", () => {
    const { db, rfp_id } = setup();
    const id = marked(db, rfp_id);
    const r = editRequirement(db, { rfp_id, requirement_id: id, actor_id: "nikki.parker", text: "Vendor acknowledges the conditions.", label: "1.1.1", mandatory_level: "mandatory", kind: "question" });
    expect(r.ok).toBe(true);
    expect(row(db, id)).toMatchObject({ kind: "question", second_read_kind: null });
    expect(events(db, "requirement.edited")[0].metadata).toMatchObject({ changed: ["second_read_kind"], before: { second_read_kind: "instruction" }, after: { second_read_kind: null } });
  });

  it("is settled when a person marks its kind, even as what it already is", () => {
    const { db, rfp_id } = setup();
    const id = marked(db, rfp_id);
    expect(changeRequirementKinds(db, { rfp_id, requirement_ids: [id], kind: "question", actor_id: "nikki.parker" }).ok).toBe(true);
    expect(row(db, id).second_read_kind).toBeNull();
    // Once settled, marking it the same again changes nothing.
    expect(changeRequirementKinds(db, { rfp_id, requirement_ids: [id], kind: "question", actor_id: "nikki.parker" }).ok).toBe(false);
  });
});

describe("changeRequirementLevels (D-306)", () => {
  const row = (db: Db, id: string) => db.select().from(requirements).where(eq(requirements.requirement_id, id)).get()!;
  it("sets How required on several rows, one event each, skipping headings and rows already there", () => {
    const { db, rfp_id } = setup();
    const add = (text: string, kind: "question" | "instruction" | "heading", mandatory_level: "mandatory" | "scored" | "informational") => addRequirement(db, { rfp_id, actor_id: "a.b", text, mandatory_level, kind, heading_level: kind === "heading" ? "1" : undefined }).requirement_id!;
    const a = add("Describe your approach.", "question", "scored");
    const b = add("Submit three copies.", "instruction", "informational");
    const c = add("Name your references.", "question", "mandatory");
    const h = add("Scope of work", "heading", "informational");
    const before = events(db, "requirement.edited").length;
    const r = changeRequirementLevels(db, { rfp_id, requirement_ids: [a, b, c, h], mandatory_level: "mandatory", actor_id: "nikki.parker" });
    expect(r).toEqual({ ok: true, message: "Set 2 rows to Mandatory. 1 was already Mandatory. 1 heading was not changed." });
    expect([row(db, a).mandatory_level, row(db, b).mandatory_level, row(db, h).mandatory_level]).toEqual(["mandatory", "mandatory", "informational"]);
    const edited = events(db, "requirement.edited").slice(before);
    expect(edited).toHaveLength(2);
    expect(edited[0].metadata).toMatchObject({ changed: ["mandatory_level"], before: { mandatory_level: "scored" }, after: { mandatory_level: "mandatory" } });
    expect(new Set(edited.map((e) => e.correlation_id)).size).toBe(1);
  });

  it("comes back row by row when each event is reversed, each to its own value", () => {
    const { db, rfp_id } = setup();
    const was = { scored: "", informational: "", requested: "" } as Record<"scored" | "informational" | "requested", string>;
    for (const level of ["scored", "informational", "requested"] as const) was[level] = addRequirement(db, { rfp_id, actor_id: "a.b", text: `A ${level} row.`, mandatory_level: level, kind: "question" }).requirement_id!;
    const from = events(db, "requirement.edited").length;
    expect(changeRequirementLevels(db, { rfp_id, requirement_ids: Object.values(was), mandatory_level: "mandatory", actor_id: "nikki.parker" }).ok).toBe(true);
    const by = { principal: { person_id: "p-nikki", actor_id: "nikki.parker", role: "writer", via: "ask", correlation_id: "u-1" } as const, undoes_turn: "turn-1" };
    for (const e of events(db, "requirement.edited").slice(from)) expect(reverserOf(e)!(db, e, by)).toEqual({ ok: true });
    for (const [level, id] of Object.entries(was)) expect(row(db, id).mandatory_level, level).toBe(level);
  });

  it("refuses an unknown level, no rows, and a press that changes nothing", () => {
    const { db, rfp_id } = setup();
    const a = addRequirement(db, { rfp_id, actor_id: "a.b", text: "Describe your approach.", mandatory_level: "requested", kind: "question" }).requirement_id!;
    expect(changeRequirementLevels(db, { rfp_id, requirement_ids: [a], mandatory_level: "required", actor_id: "a.b" }).ok).toBe(false);
    expect(changeRequirementLevels(db, { rfp_id, requirement_ids: [], mandatory_level: "scored", actor_id: "a.b" }).ok).toBe(false);
    expect(changeRequirementLevels(db, { rfp_id, requirement_ids: [a], mandatory_level: "requested", actor_id: "a.b" })).toEqual({ ok: false, message: "Nothing changed. 1 was already Requested." });
  });
});

describe("removeRequirement", () => {
  it("soft-removes: the row leaves every question list and the view, and a re-run doesn't add it back", async () => {
    const { db, rfp_id } = setup();
    withPackage(db, rfp_id);
    await decomposeRequirements(db, decomposed("Describe your approach."), rfp_id, "c1");
    const [row] = db.select().from(requirements).all();
    const r = removeRequirement(db, { rfp_id, requirement_id: row.requirement_id, actor_id: "nikki.parker" });
    expect(r.ok).toBe(true);
    expect(db.select().from(requirements).get()).toMatchObject({ kind: "boilerplate", status: "not_applicable" });
    expect(requirementsView(db, rfp_id).rows).toHaveLength(0);
    expect(events(db, "requirement.removed")[0]).toMatchObject({ previous_state: "question", new_state: "not_applicable" });
    const again = await decomposeRequirements(db, decomposed("Describe your approach."), rfp_id, "c2");
    expect(again.requirements_written).toBe(0);
    expect(removeRequirement(db, { rfp_id, requirement_id: row.requirement_id, actor_id: "a.b" }).ok).toBe(false);
  });

  it("refuses when a draft or an expert question depends on it, and says so", () => {
    const { db, rfp_id } = setup();
    const { requirement_id } = addRequirement(db, { rfp_id, actor_id: "a.b", text: "Q one.", mandatory_level: "mandatory", kind: "question" });
    // A person's draft holds the row (D-521: Signet's own untouched draft would go with it).
    db.insert(response_items).values({ rfp_id, requirement_id: requirement_id!, response_text: "Draft.", edited_by: "a.b" }).run();
    db.insert(sme_questions).values({ rfp_id, requirement_id: requirement_id!, domain: "security", subject: "S", body: "B" }).run();
    expect(removeRequirement(db, { rfp_id, requirement_id: requirement_id!, actor_id: "a.b" })).toEqual({
      ok: false,
      message: "It has a draft answer and an expert question that depend on it, so it cannot be removed.",
    });
    expect(db.select().from(requirements).get()!.kind).toBe("question");
  });

  it("removes a question whose only work is Signet's untouched draft and guess, and Undo brings all three back (D-521)", () => {
    const { db, rfp_id } = setup();
    const { requirement_id } = addRequirement(db, { rfp_id, actor_id: "a.b", text: "Q one.", mandatory_level: "mandatory", kind: "question" });
    const draft = db.insert(response_items).values({ rfp_id, requirement_id: requirement_id!, response_text: "Signet's draft." }).returning().get();
    const guess = db
      .insert(proposed_changes)
      .values({ rfp_id, source: "best_guess", batch_id: "autopilot", target_type: "response_item", target_id: requirement_id!, base_version: 0, base_text: "", current_version: 0, proposed_text: "[To confirm: x]", decision: "pending", created_by: "system" })
      .returning()
      .get();
    expect(removeRequirement(db, { rfp_id, requirement_id: requirement_id!, actor_id: "a.b" }).ok).toBe(true);
    expect(db.select().from(response_items).all()).toHaveLength(0);
    expect(db.select().from(proposed_changes).get()).toMatchObject({ decision: "rejected" });
    // Set aside as the system's: it holds no question, and the first-drafts Put back does not offer it.
    expect(heldByGuess(db, rfp_id).has(requirement_id!)).toBe(false);
    expect(putBackPreview(db, rfp_id).ok).toBe(false);
    const by = { principal: { person_id: "p-a", actor_id: "a.b", role: "writer", via: "button", correlation_id: "u-1" } as const, undoes_turn: "turn-1" };
    const [removed] = events(db, "requirement.removed");
    expect(reverserOf(removed)!(db, removed, by)).toEqual({ ok: true });
    expect(db.select().from(requirements).get()!.kind).toBe("question");
    expect(db.select().from(response_items).get()).toMatchObject({ response_item_id: draft.response_item_id, response_text: "Signet's draft." });
    expect(db.select().from(proposed_changes).where(eq(proposed_changes.proposed_change_id, guess.proposed_change_id)).get()).toMatchObject({ decision: "pending" });
  });

  it("refuses to remove a question whose draft Signet rewrote from a person's note: that version is theirs (D-521)", () => {
    const { db, rfp_id } = setup();
    const { requirement_id } = addRequirement(db, { rfp_id, actor_id: "a.b", text: "Q one.", mandatory_level: "mandatory", kind: "question" });
    const v = db.insert(response_items).values({ rfp_id, requirement_id: requirement_id!, response_text: "Rewritten from the note.", version: 2 }).returning().get();
    db.insert(workflow_events).values({ rfp_id, correlation_id: "rev", event_type: "response_item.drafted", actor_type: "system", actor_id: "draft.draftResponse", related_object_type: "response_item", related_object_id: v.response_item_id, metadata: { requirement_id, version: 2, revised_from: 1 } }).run();
    expect(removeRequirement(db, { rfp_id, requirement_id: requirement_id!, actor_id: "a.b" })).toMatchObject({ ok: false });
    expect(db.select().from(response_items).all()).toHaveLength(1);
  });

  it("retypes a question whose only work is Signet's draft, and Undo makes it a question with its draft again (D-521)", () => {
    const { db, rfp_id } = setup();
    const { requirement_id } = addRequirement(db, { rfp_id, actor_id: "a.b", text: "Q one.", mandatory_level: "mandatory", kind: "question" });
    db.insert(response_items).values({ rfp_id, requirement_id: requirement_id!, response_text: "Signet's draft." }).run();
    expect(changeRequirementKinds(db, { rfp_id, requirement_ids: [requirement_id!], kind: "instruction", actor_id: "a.b" }).ok).toBe(true);
    expect(db.select().from(response_items).all()).toHaveLength(0);
    const by = { principal: { person_id: "p-a", actor_id: "a.b", role: "writer", via: "button", correlation_id: "u-2" } as const, undoes_turn: "turn-2" };
    const edit = events(db, "requirement.edited").at(-1)!;
    expect(reverserOf(edit)!(db, edit, by)).toEqual({ ok: true });
    expect(db.select().from(requirements).get()!.kind).toBe("question");
    expect(db.select().from(response_items).all()).toHaveLength(1);
  });

  it("records how the person acted on what it sets aside: a turn in Ask is named as Ask (D-521)", () => {
    const { db, rfp_id } = setup();
    const { requirement_id } = addRequirement(db, { rfp_id, actor_id: "a.b", text: "Q one.", mandatory_level: "mandatory", kind: "question" });
    db.insert(response_items).values({ rfp_id, requirement_id: requirement_id!, response_text: "Signet's draft." }).run();
    expect(removeRequirement(db, { rfp_id, requirement_id: requirement_id!, actor_id: "a.b", via: "ask" }).ok).toBe(true);
    expect(events(db, "response_item.draft_withdrawn").map(viaOf)).toEqual(["ask"]);
  });

  it("leaves Signet's draft in place when the row's own change fails: one transaction (D-521)", () => {
    const { db, rfp_id } = setup();
    const { requirement_id } = addRequirement(db, { rfp_id, actor_id: "a.b", text: "Q one.", mandatory_level: "mandatory", kind: "question" });
    db.insert(response_items).values({ rfp_id, requirement_id: requirement_id!, response_text: "Signet's draft." }).run();
    db.run(sql`create trigger requirements_fail before update on requirements begin select raise(abort, 'no'); end`);
    expect(() => removeRequirement(db, { rfp_id, requirement_id: requirement_id!, actor_id: "a.b" })).toThrow();
    expect(() => changeRequirementKinds(db, { rfp_id, requirement_ids: [requirement_id!], kind: "instruction", actor_id: "a.b" })).toThrow();
    expect(() => editRequirement(db, { rfp_id, requirement_id: requirement_id!, actor_id: "a.b", text: "Q one.", mandatory_level: "mandatory", kind: "instruction" })).toThrow();
    expect(db.select().from(response_items).all()).toHaveLength(1);
    expect(events(db, "response_item.draft_withdrawn")).toHaveLength(0);
  });

  it("removes a row with a decided gate and an open department item: the gate is Not a gate, the item taken back, and Undo puts both back (D-545)", () => {
    const { db, rfp_id } = setup();
    const { requirement_id } = addRequirement(db, { rfp_id, actor_id: "a.b", text: "Hold a license.", mandatory_level: "mandatory", kind: "question" });
    const gate = db
      .insert(requirement_gates)
      .values({ rfp_id, requirement_id: requirement_id!, gate_category: "licensing", system_classification: "unresolved", system_rationale: "r", confidence: 0.5, final_disposition: "pass", decided_by: "nikki.parker", decided_at: "2026-11-01T00:00:00.000Z", decision_notes: "Licensed in all states." })
      .returning()
      .get();
    const dept = db.insert(departments).values({ name: "Compliance" }).returning().get();
    const ask = db.insert(department_asks).values({ send_id: "s", department_id: dept.department_id, rfp_id, requirement_id: requirement_id!, sent_by: "p-nikki" }).returning().get();

    expect(removeRequirement(db, { rfp_id, requirement_id: requirement_id!, actor_id: "a.b" })).toEqual({ ok: true, message: "Question removed. Its gate is recorded as Not a gate." });
    expect(db.select().from(requirement_gates).get()).toMatchObject({ final_disposition: "not_a_gate", decided_by: "a.b", decision_notes: "The question was removed." });
    expect(db.select().from(department_asks).get()).toMatchObject({ state: "taken_back", closed_by: "a.b" });

    const by = { principal: { person_id: "p-a", actor_id: "a.b", role: "writer", via: "button", correlation_id: "u-3" } as const, undoes_turn: "turn-3" };
    const [removed] = events(db, "requirement.removed");
    expect(removed.metadata).toMatchObject({ gate_with_row: { gate_id: gate.gate_id, asks: [ask.department_ask_id] } });
    expect(reverserOf(removed)!(db, removed, by)).toEqual({ ok: true });
    expect(db.select().from(requirement_gates).get()).toMatchObject({ final_disposition: "pass", decided_by: "nikki.parker", decided_at: "2026-11-01T00:00:00.000Z", decision_notes: "Licensed in all states." });
    expect(db.select().from(department_asks).get()).toMatchObject({ state: "open", closed_by: null, closed_at: null });
    expect(events(db, "department.ask_reopened")).toHaveLength(1);
  });

  it("leaves a gate someone decided after the removal as they decided it when the row comes back (D-545)", () => {
    const { db, rfp_id } = setup();
    const { requirement_id } = addRequirement(db, { rfp_id, actor_id: "a.b", text: "Hold a license.", mandatory_level: "mandatory", kind: "question" });
    db.insert(requirement_gates).values({ rfp_id, requirement_id: requirement_id!, gate_category: "licensing", system_classification: "unresolved", system_rationale: "r", confidence: 0.5 }).run();
    expect(removeRequirement(db, { rfp_id, requirement_id: requirement_id!, actor_id: "a.b" }).ok).toBe(true);
    const gate = db.select().from(requirement_gates).get()!;
    decideGate(db, { gate_id: gate.gate_id, final_disposition: "fail", decided_by: "nikki.parker" });
    const by = { principal: { person_id: "p-a", actor_id: "a.b", role: "writer", via: "button", correlation_id: "u-4" } as const, undoes_turn: "turn-4" };
    const [removed] = events(db, "requirement.removed");
    expect(reverserOf(removed)!(db, removed, by)).toEqual({ ok: true });
    expect(db.select().from(requirements).get()!.kind).toBe("question");
    expect(db.select().from(requirement_gates).get()).toMatchObject({ final_disposition: "fail", decided_by: "nikki.parker" });
  });
});

describe("required artifacts", () => {
  it("adds one, refuses the same name twice, and removes it", () => {
    const { db, rfp_id } = setup();
    expect(addRequiredArtifact(db, { rfp_id, actor_id: "a.b", name: "  Signed  W-9 " })).toEqual({ ok: true, message: "Signed W-9 added." });
    expect(addRequiredArtifact(db, { rfp_id, actor_id: "a.b", name: "signed w-9" }).ok).toBe(false);
    const [a] = db.select().from(required_artifacts).all();
    expect(removeRequiredArtifact(db, { rfp_id, required_artifact_id: a.required_artifact_id, actor_id: "a.b" }).ok).toBe(true);
    expect(db.select().from(required_artifacts).all()).toHaveLength(0);
    expect(events(db, "required_artifact.added")).toHaveLength(1);
    expect(events(db, "required_artifact.removed")).toHaveLength(1);
  });

  it("won't remove one that's marked provided", () => {
    const { db, rfp_id } = setup();
    const a = db.insert(required_artifacts).values({ rfp_id, name: "Certificate of insurance", provided: true, provided_by: "a.b" }).returning().get();
    expect(removeRequiredArtifact(db, { rfp_id, required_artifact_id: a.required_artifact_id, actor_id: "a.b" }).message).toMatch(/marked provided/);
    expect(db.select().from(required_artifacts).all()).toHaveLength(1);
  });

  it("a re-run doesn't add back one a person removed, until they add it again", async () => {
    const { db, rfp_id } = setup();
    withPackage(db, rfp_id);
    await decomposeRequirements(db, decomposed("Describe your approach.", ["Signed cover letter"]), rfp_id, "c1");
    const [a] = db.select().from(required_artifacts).all();
    removeRequiredArtifact(db, { rfp_id, required_artifact_id: a.required_artifact_id, actor_id: "a.b" });
    const again = await decomposeRequirements(db, decomposed("Describe your approach.", ["Signed cover letter"]), rfp_id, "c2");
    expect(again.artifacts_written).toBe(0);
    expect(db.select().from(required_artifacts).all()).toHaveLength(0);
    addRequiredArtifact(db, { rfp_id, actor_id: "a.b", name: "Signed cover letter" });
    expect(db.select().from(required_artifacts).all()).toHaveLength(1);
  });
});
