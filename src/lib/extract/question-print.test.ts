import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { Principal } from "@/lib/actions/principal";
import { openDb } from "@/lib/domain/db";
import { requirements, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { documentOf } from "@/lib/write/document";
import { addRequirement } from "./edit";
import { QUESTION_PRINT_REVERSERS, printsQuestion, setQuestionPrint } from "./question-print";
import { questionPrintLine } from "./question-print-words";
import { questionPrintPreview } from "./requirement-previews";
import { touchedRequirementIds } from "./reread";
import { requirementsView } from "./requirements-view";

const NIKKI: Principal = { person_id: "p-nikki", actor_id: "nikki.parker", role: "writer", via: "button", correlation_id: "c-1" };

/** Oakland's shape: a heading with only a place-holder question under it, then a real one. */
function setup() {
  const db = openDb(":memory:");
  const r = db.insert(rfp_opportunities).values({ rfp_name: "Oakland", issuer_name: "City of Oakland", lifecycle_state: "drafting" }).returning().get();
  let n = 0;
  const row = (kind: "question" | "heading", text: string, extra: Partial<typeof requirements.$inferInsert> = {}) =>
    db
      .insert(requirements)
      .values({ rfp_id: r.rfp_id, ordinal: n++, category: "general", kind, heading_level: kind === "heading" ? 1 : null, requirement_text: text, normalized_requirement: text, ...extra })
      .returning()
      .get();
  const heading = row("heading", "Company Introduction", { source_label: "2" });
  const holder = row("question", "Delete question upon export.");
  const real = row("question", "Describe your approach to quality assurance.", { source_label: "2.1" });
  return { db, rfp_id: r.rfp_id, heading, holder, real };
}

const fresh = (db: ReturnType<typeof openDb>, id: string) => db.select().from(requirements).where(eq(requirements.requirement_id, id)).get()!;

describe("D-342: a question's words in the response", () => {
  it("are included by default, and a writer leaves them out on a question only", () => {
    const { db, rfp_id, heading, holder } = setup();
    expect(printsQuestion(holder)).toBe(true);
    expect(setQuestionPrint(db, NIKKI, { rfp_id, requirement_id: heading.requirement_id, print: false }).ok).toBe(false);
    expect(setQuestionPrint(db, NIKKI, { rfp_id, requirement_id: holder.requirement_id, print: true })).toMatchObject({ ok: false, message: "Nothing changed: its words are already in the response." });
    expect(questionPrintPreview(db, { rfp_id, requirement_id: holder.requirement_id, print: false })).toMatchObject({ shows: { before: true, after: false } });
    expect(setQuestionPrint(db, NIKKI, { rfp_id, requirement_id: holder.requirement_id, print: false })).toMatchObject({ ok: true });
    expect(fresh(db, holder.requirement_id).question_print).toBe(false);
    // Put back, it is null again: a question nobody changed and one put back read the same.
    expect(setQuestionPrint(db, NIKKI, { rfp_id, requirement_id: holder.requirement_id, print: true }).ok).toBe(true);
    expect(fresh(db, holder.requirement_id).question_print).toBeNull();
  });

  it("keeps the question through Read the RFP again", () => {
    const { db, rfp_id, holder, real } = setup();
    setQuestionPrint(db, NIKKI, { rfp_id, requirement_id: holder.requirement_id, print: false });
    const kept = touchedRequirementIds(db, rfp_id);
    expect(kept.has(holder.requirement_id)).toBe(true);
    expect(kept.has(real.requirement_id)).toBe(false);
  });

  it("is undone in Ask while nobody has changed it since", () => {
    const { db, rfp_id, holder } = setup();
    setQuestionPrint(db, NIKKI, { rfp_id, requirement_id: holder.requirement_id, print: false });
    const e = db.select().from(workflow_events).where(eq(workflow_events.event_type, "requirement.question_print_set")).get()!;
    const undo = QUESTION_PRINT_REVERSERS["requirement.question_print_set"];
    expect(undo(db, e, { principal: NIKKI, undoes_turn: "t-1" })).toEqual({ ok: true });
    expect(fresh(db, holder.requirement_id).question_print).toBeNull();
    expect(undo(db, e, { principal: NIKKI, undoes_turn: "t-1" }).ok).toBe(false);
  });

  it("shows on the sheet who left them out and the heading the answer stays under, and in Writing as a quiet line", () => {
    const { db, rfp_id, holder, real } = setup();
    setQuestionPrint(db, NIKKI, { rfp_id, requirement_id: holder.requirement_id, print: false });
    const rows = requirementsView(db, rfp_id).rows;
    const w = rows.find((r) => r.id === holder.requirement_id)!.question_words!;
    expect(w).toMatchObject({ print: false, heading: "Company Introduction" });
    expect(w.by).toBeTruthy();
    expect(rows.find((r) => r.id === real.requirement_id)!.question_words).toMatchObject({ print: true });
    expect(rows.find((r) => r.kind === "heading")!.question_words).toBeNull();
    expect(questionPrintLine({ ...w, by: "Nikki Parker", at: null }, () => "")).toBe("Set by Nikki Parker. Only the answer is included, under “Company Introduction”. The question's words stay here for the writers.");
    const answers = documentOf(db, rfp_id, []).sections.flatMap((s) => s.blocks).filter((b) => b.kind === "answer");
    expect(answers.map((a) => a.kind === "answer" && a.answer_only)).toEqual([true, false]);
  });

  it("can be left out when a writer adds a question by hand", () => {
    const { db, rfp_id, holder } = setup();
    const added = addRequirement(db, { rfp_id, actor_id: "nikki.parker", text: "Company introduction", mandatory_level: "mandatory", kind: "question", after: holder.requirement_id, question_print: false });
    expect(added.ok).toBe(true);
    expect(fresh(db, added.requirement_id!).question_print).toBe(false);
    // The sheet says who left them out, and the heading the answer is under.
    expect(requirementsView(db, rfp_id).rows.find((r) => r.id === added.requirement_id)!.question_words).toMatchObject({ print: false, heading: "Company Introduction", by: expect.any(String) });
    // A heading never takes it.
    const h = addRequirement(db, { rfp_id, actor_id: "nikki.parker", text: "Staffing", mandatory_level: "mandatory", kind: "heading", heading_level: 1, question_print: false });
    expect(fresh(db, h.requirement_id!).question_print).toBeNull();
  });
});
