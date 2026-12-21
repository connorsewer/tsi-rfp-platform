import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import { expert_documents, package_items, people, requirements, review_requests, rfp_opportunities, sme_questions, source_references, workflow_events } from "@/lib/domain/schema";
import { openActs } from "@/lib/today/acts";
import { sendDocument } from "./expert-document";
import { closeDocument, documentPage, documentStatuses, finishDocument, saveDocumentAnswer } from "./expert-document-view";
import { teamViewer } from "@/lib/today/viewer";

// D-270: the expert's page for a document, their answers and "I'm done", and the sender's Close review.

const NOW = new Date("2026-10-21T15:00:00.000Z");

function seed() {
  const db: Db = openDb(":memory:");
  const rfp = db.insert(rfp_opportunities).values({ rfp_name: "UCLA Health RFP", issuer_name: "UCLA", lifecycle_state: "drafting", opportunity_owner_id: "nikki.parker", submission_deadline: "2026-11-20T22:00:00.000Z" }).returning().get();
  const mike = db.insert(people).values({ name: "Mike Morris", department: "IT" }).returning().get();
  const lisa = db.insert(people).values({ name: "Lisa Reese", department: "Compliance" }).returning().get();
  const appendix = db
    .insert(package_items)
    .values({ rfp_id: rfp.rfp_id, source_type: "manual_upload", original_filename: "Appendix - Data Security.pdf", normalized_display_name: "Appendix - Data Security.pdf", storage_reference: "/tmp/a.pdf", captured_by: "test" })
    .returning()
    .get();
  let n = 0;
  const row = (kind: string, label: string, text: string, level: number | null = null) => {
    const ref = db.insert(source_references).values({ source_object_type: "package_item", source_object_id: appendix.package_item_id, locator_type: "page", locator_value: "1", captured_by: "test" }).returning().get();
    return db
      .insert(requirements)
      .values({ rfp_id: rfp.rfp_id, ordinal: n++, requirement_text: text, normalized_requirement: text, category: "security", source_label: label, kind: kind as never, mandatory_level: kind === "heading" || kind === "boilerplate" ? "informational" : "mandatory", heading_level: level, source_reference_ids: [ref.source_reference_id] })
      .returning()
      .get();
  };
  row("heading", "ARTICLE 1", "PURPOSE", 1);
  row("boilerplate", "A", "Supplier may gain access to Institutional Information.");
  const plan = row("instruction", "C.1", "Supplier's security plan must be supported by a third-party certification.");
  const art8 = row("heading", "ARTICLE 8", "NOTIFICATION OF CORRESPONDENCE", 1);
  const q = row("question", "8.A", "Describe how you would notify UC of correspondence.");
  const send = (person_id: string, more: Partial<Parameters<typeof sendDocument>[1]> = {}) => {
    const sent = sendDocument(db, { rfp_id: rfp.rfp_id, target: { package_item_id: appendix.package_item_id }, person_id, actor_id: "nikki.parker", now: NOW, ...more });
    if (!sent.ok) throw new Error(sent.message);
    const token = sent.result.path!.replace(/^\/r\//, "");
    return { ...sent.result, token, desk: { rfp_id: sent.result.document.rfp_id, person_id: sent.result.document.person_id } };
  };
  return { db, rfp, mike, lisa, appendix, plan, art8, q, send };
}

describe("the expert's page for a document (D-270)", () => {
  it("shows the document in its order, folded by its articles, with the context rows beside the items", () => {
    const { db, mike, send } = seed();
    const s = send(mike.person_id);
    const page = documentPage(db, s.desk, s.token, s.document.expert_document_id)!;
    expect(page.sections.map((x) => [x.title, x.items, x.open])).toEqual([
      ["ARTICLE 1 PURPOSE", 1, 1],
      ["ARTICLE 8 NOTIFICATION OF CORRESPONDENCE", 1, 1],
    ]);
    expect(page.sections[0].rows.map((r) => [r.type, r.label])).toEqual([
      ["context", "A"],
      ["item", "C.1"],
    ]);
    expect([page.answered, page.total, page.next?.label, page.closed, page.file, page.confirm]).toEqual([0, 2, "C.1", false, true, null]);
  });

  it("saves an answer as the person the link names, lets them change it, and tells the sender when they're done", () => {
    const { db, mike, send } = seed();
    const s = send(mike.person_id);
    const page = documentPage(db, s.desk, s.token, s.document.expert_document_id)!;
    const item = page.sections[0].rows.find((r) => r.type === "item")!;
    if (item.type !== "item") throw new Error("no item");
    const id = item.item.sme_question_id;
    expect(saveDocumentAnswer(db, { token: s.token, expert_document_id: s.document.expert_document_id, sme_question_id: id, answer: "   ", now: NOW })).toMatchObject({ ok: false });
    expect(saveDocumentAnswer(db, { token: s.token, expert_document_id: s.document.expert_document_id, sme_question_id: id, answer: "Yes: SOC 2 Type II.", now: NOW })).toEqual({ ok: true, message: "Saved." });
    expect(saveDocumentAnswer(db, { token: s.token, expert_document_id: s.document.expert_document_id, sme_question_id: id, answer: "Yes: SOC 2 Type II, renewed in June.", verdict: "meets", now: NOW })).toEqual({ ok: true, message: "Saved." });
    const q = db.select().from(sme_questions).where(eq(sme_questions.sme_question_id, id)).get()!;
    expect([q.status, q.answer_text]).toEqual(["answered", "Yes: SOC 2 Type II, renewed in June."]);
    expect(db.select().from(review_requests).where(eq(review_requests.review_id, item.item.review_id)).get()?.status).toBe("completed");
    expect(db.select().from(workflow_events).where(eq(workflow_events.event_type, "review_request.recorded")).all()).toHaveLength(1);

    // Today: one line for the document, not one per item, until Mike says he's done.
    const line = () => openActs(db, teamViewer(), NOW).filter((a) => a.kind === "waiting_sme");
    expect(line().map((a) => [a.title, a.objectLabel])).toEqual([["Mike Morris: Appendix - Data Security", "UCLA Health RFP · 1 of 2 answered"]]);
    expect(finishDocument(db, { token: s.token, expert_document_id: s.document.expert_document_id, note: "8.A is for Legal.", now: NOW })).toMatchObject({ ok: true });
    expect(line().map((a) => [a.title, a.waitingOn?.status])).toEqual([["Mike Morris finished Appendix - Data Security", "Finished"]]);
    expect(db.select().from(expert_documents).get()?.finished_note).toBe("8.A is for Legal.");
  });

  it("refuses an answer on a link that is not the person's, or after the sender closed the review", () => {
    const { db, mike, lisa, art8, send } = seed();
    const s = send(mike.person_id);
    const other = sendDocument(db, { rfp_id: s.document.rfp_id, target: { heading_requirement_id: art8.requirement_id }, person_id: lisa.person_id, actor_id: "nikki.parker", now: NOW, ask_kind: "confirm_only" });
    if (!other.ok) throw new Error(other.message);
    const lisaToken = other.result.path!.replace(/^\/r\//, "");
    const mine = db.select().from(sme_questions).where(eq(sme_questions.sme_person_id, mike.person_id)).get()!;
    expect(saveDocumentAnswer(db, { token: lisaToken, expert_document_id: s.document.expert_document_id, sme_question_id: mine.sme_question_id, answer: "x", now: NOW })).toEqual({ ok: false, message: "That document is not on this link." });
    const closed = closeDocument(db, { rfp_id: s.document.rfp_id, expert_document_id: s.document.expert_document_id, actor_id: "nikki.parker", now: NOW });
    expect(closed).toMatchObject({ ok: true, withdrawn: 2 });
    expect(saveDocumentAnswer(db, { token: s.token, expert_document_id: s.document.expert_document_id, sme_question_id: mine.sme_question_id, answer: "x", now: NOW })).toMatchObject({ ok: false });
    expect(db.select().from(sme_questions).where(eq(sme_questions.sme_person_id, mike.person_id)).all().map((q) => q.status)).toEqual(["withdrawn", "withdrawn"]);
    const page = documentPage(db, s.desk, s.token, s.document.expert_document_id)!;
    expect([page.closed, page.next]).toEqual([true, null]);
    // A closed review leaves Today; Lisa's stays.
    expect(openActs(db, teamViewer(), NOW).filter((a) => a.kind === "waiting_sme").map((a) => a.title)).toEqual(["Lisa Reese: Appendix - Data Security, ARTICLE 8 NOTIFICATION OF CORRESPONDENCE"]);
    expect(documentStatuses(db, s.document.rfp_id).map((d) => [d.person_name, d.total, d.open]).sort()).toEqual([
      ["Lisa Reese", 1, 1],
      ["Mike Morris", 0, 0],
    ]);
  });

  it("shows a person asked only to confirm one item above the section, with every row to read", () => {
    const { db, lisa, art8 } = seed();
    const sent = sendDocument(db, { rfp_id: art8.rfp_id, target: { heading_requirement_id: art8.requirement_id }, person_id: lisa.person_id, actor_id: "nikki.parker", now: NOW, ask_kind: "confirm_only" });
    if (!sent.ok) throw new Error(sent.message);
    const token = sent.result.path!.replace(/^\/r\//, "");
    const page = documentPage(db, sent.result.document, token, sent.result.document.expert_document_id)!;
    expect(page.confirm).toMatchObject({ kind: "gate", open: true, answer: null });
    expect(page.sections.flatMap((x) => x.rows.map((r) => r.type))).toEqual(["context"]);
    expect([page.answered, page.total]).toEqual([0, 1]);
    expect(saveDocumentAnswer(db, { token, expert_document_id: sent.result.document.expert_document_id, sme_question_id: page.confirm!.sme_question_id, answer: "We meet this.", now: NOW })).toEqual({ ok: true, message: "Saved." });
  });
});
