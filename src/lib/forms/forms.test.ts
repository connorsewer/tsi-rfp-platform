import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import { document_passages, expert_documents, package_items, people, required_artifacts, requirements, rfp_opportunities, sme_questions, source_references, workflow_events } from "@/lib/domain/schema";
import { touchedRequirementIds } from "@/lib/extract/reread";
import { copyCheck, copyChoices } from "@/lib/review/expert-copy";
import { addDocumentFile } from "@/lib/review/expert-document-files";
import { documentPage, saveDocumentAnswer } from "@/lib/review/expert-document-view";
import { sendDocument } from "@/lib/review/expert-document";
import { openFormSend, placeChoices, placeForm } from "./form-place";
import { sendForm, takeBackForm } from "./form-send";
import { formWork, formWorkViews, stateWords } from "./form-work";
import { fileOfRows } from "@/lib/extract/list-confirm";
import { inDocumentOrder } from "@/lib/extract/outline";

// D-412: forms on Forms and exhibits as a work list: linked to their pages, sent to one expert, sent back, used.

const NOW = new Date("2026-11-10T15:00:00.000Z");
const PDF = Buffer.from("%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n");

let roots: string[] = [];
const cwd = process.cwd();
afterEach(() => {
  process.chdir(cwd);
  for (const r of roots) fs.rmSync(r, { recursive: true, force: true });
  roots = [];
});
const inTmp = () => {
  const r = fs.mkdtempSync(path.join(os.tmpdir(), "forms-"));
  roots.push(r);
  process.chdir(r);
};

function seed() {
  const db: Db = openDb(":memory:");
  const rfp = db.insert(rfp_opportunities).values({ rfp_name: "Minnesota DCT", issuer_name: "State of Minnesota", lifecycle_state: "drafting", opportunity_owner_id: "nikki.parker", submission_deadline: "2026-11-20T22:00:00.000Z" }).returning().get();
  const kelsey = db.insert(people).values({ name: "Kelsey Hart", department: "HR" }).returning().get();
  const sam = db.insert(people).values({ name: "Sam Ortiz", department: "Finance" }).returning().get();
  const file = db.insert(package_items).values({ rfp_id: rfp.rfp_id, source_type: "manual_upload", original_filename: "RFP.pdf", normalized_display_name: "RFP.pdf", mime_type: "application/pdf", captured_by: "nikki.parker", storage_reference: "unused/RFP.pdf", page_count: 60 }).returning().get();
  let n = 0;
  const row = (kind: string, text: string, page: number, level: number | null = null) => {
    const passage_id = `p${n}`;
    db.insert(document_passages).values({ passage_id, package_item_id: file.package_item_id, rfp_id: rfp.rfp_id, ordinal: n, shape: "paragraph", text, label: null, body_start: 0, page, locator: `page ${page}`, anchor: [], style: {}, char_count: text.length }).run();
    return db
      .insert(requirements)
      .values({ rfp_id: rfp.rfp_id, ordinal: n++, requirement_text: text, normalized_requirement: text, category: "certification", kind: kind as never, mandatory_level: "informational", heading_level: level, passage_ids: [passage_id] })
      .returning()
      .get();
  };
  const scope = row("heading", "SECTION 4: SCOPE OF WORK", 10, 1);
  const attC = row("heading", "ATTACHMENT C: Cost Proposal Form", 41, 1);
  row("boilerplate", "Complete every line of the cost proposal.", 42);
  const attD = row("heading", "ATTACHMENT D: Workforce and Equal Pay Declaration", 45, 1);
  row("boilerplate", "Sign the declaration.", 46);
  const form = db.insert(required_artifacts).values({ rfp_id: rfp.rfp_id, name: "Attachment D Workforce declaration", kind: "form" }).returning().get();
  const other = db.insert(required_artifacts).values({ rfp_id: rfp.rfp_id, name: "Attachment C Cost proposal", kind: "form" }).returning().get();
  const name = (id: string) => db.select({ name: people.name }).from(people).where(eq(people.person_id, id)).get()?.name ?? "An expert";
  const link = (id = form.required_artifact_id, heading = attD.requirement_id, from = 45, to = 46) =>
    placeForm(db, { rfp_id: rfp.rfp_id, required_artifact_id: id, requirement_id: heading, package_item_id: file.package_item_id, from_page: from, to_page: to, actor_id: "nikki.parker" }, name, NOW);
  const send = (person_id = kelsey.person_id, id = form.required_artifact_id) => sendForm(db, { rfp_id: rfp.rfp_id, required_artifact_id: id, person_id, actor_id: "nikki.parker", due: "2026-11-12", now: NOW });
  const work = (at = NOW) => formWork(db, rfp.rfp_id, at).get(form.required_artifact_id)!;
  return { db, rfp, kelsey, sam, file, scope, attC, attD, form, other, link, send, work, name, row };
}

const tokenOf = (path: string | null) => path!.replace(/^\/r\//, "");

describe("linking a form to its pages (D-412)", () => {
  it("puts the heading that names the form first, with its pages up to the next heading", () => {
    const { db, rfp, form, attD } = seed();
    const choices = placeChoices(db, rfp.rfp_id, form.required_artifact_id);
    expect(choices[0]).toMatchObject({ requirement_id: attD.requirement_id, title: "ATTACHMENT D: Workforce and Equal Pay Declaration", from_page: 45, to_page: 60, best: true });
    const attC = choices.find((c) => c.title.startsWith("ATTACHMENT C"))!;
    expect([attC.from_page, attC.to_page, attC.best]).toEqual([41, 44, false]);
    // The whole file is a place too, for a form that is a file of its own.
    expect(choices.some((c) => c.requirement_id === null && c.from_page === 1 && c.to_page === 60)).toBe(true);
  });

  it("runs a heading's pages to the next heading at its level or above, past the headings under it", () => {
    const { db, rfp, form, attD, row } = seed();
    const d1 = row("heading", "D.1 Instructions", 47, 2);
    const d2 = row("heading", "D.2 Signature", 50, 2);
    row("heading", "ATTACHMENT E: References", 55, 1);
    const pages = (id: string) => placeChoices(db, rfp.rfp_id, form.required_artifact_id).find((c) => c.requirement_id === id)!;
    expect([pages(attD.requirement_id).from_page, pages(attD.requirement_id).to_page]).toEqual([45, 54]);
    expect([pages(d1.requirement_id).from_page, pages(d1.requirement_id).to_page]).toEqual([47, 49]);
    expect([pages(d2.requirement_id).from_page, pages(d2.requirement_id).to_page]).toEqual([50, 54]);
  });

  it("puts the heading where a form was found first when no title shares its words, then the rest in the RFP's order", () => {
    const { db, rfp, file, scope, attC, attD, form, other } = seed();
    const ref = db.insert(source_references).values({ source_object_type: "package_item", source_object_id: file.package_item_id, locator_type: "page", locator_value: "46", captured_by: "former.writer" }).returning().get();
    const pricing = db.insert(required_artifacts).values({ rfp_id: rfp.rfp_id, name: "Pricing sheet", kind: "form", source_reference_ids: [ref.source_reference_id] }).returning().get();
    const choices = placeChoices(db, rfp.rfp_id, pricing.required_artifact_id);
    expect(choices.map((c) => [c.requirement_id, c.best])).toEqual([
      [attD.requirement_id, true],
      [scope.requirement_id, false],
      [attC.requirement_id, false],
      [null, false],
    ]);
    // The list ranks every form the same way, and shows its first 12.
    const views = formWorkViews(db, rfp.rfp_id, NOW);
    for (const f of [form, other, pricing]) expect(views.get(f.required_artifact_id)!.places).toEqual(placeChoices(db, rfp.rfp_id, f.required_artifact_id).slice(0, 12));
  });

  it("gives the Requirements list the same forms from the rows it read as from its own read", () => {
    const { db, rfp, link } = seed();
    link();
    const rows = inDocumentOrder(db, rfp.rfp_id);
    expect(formWorkViews(db, rfp.rfp_id, NOW, { rows, fileOf: fileOfRows(db, rfp.rfp_id, rows) })).toEqual(formWorkViews(db, rfp.rfp_id, NOW));
  });

  it("stores the pages the person chose, records it, and keeps the heading through Read again", () => {
    const { db, rfp, form, attD, link } = seed();
    expect(link()).toMatchObject({ ok: true, message: "Attachment D Workforce declaration is linked to ATTACHMENT D: Workforce and Equal Pay Declaration, pages 45-46." });
    const place = db.select().from(required_artifacts).where(eq(required_artifacts.required_artifact_id, form.required_artifact_id)).get()!.form_place;
    expect(place).toMatchObject({ requirement_id: attD.requirement_id, from_page: 45, to_page: 46, by: "nikki.parker" });
    expect(db.select().from(workflow_events).where(eq(workflow_events.event_type, "required_artifact.placed")).all()).toHaveLength(1);
    expect(touchedRequirementIds(db, rfp.rfp_id).has(attD.requirement_id)).toBe(true);
    expect(link()).toMatchObject({ ok: true, message: "Nothing changed: it is linked there already." });
  });

  it("checks the pages against the file", () => {
    const { link } = seed();
    expect(link(undefined, undefined, 45, 61)).toMatchObject({ ok: false, message: "RFP has 60 pages. Choose pages up to 60." });
    expect(link(undefined, undefined, 46, 45)).toMatchObject({ ok: false, message: "The last page comes on or after the first page." });
  });
});

describe("sending a form to an expert (D-412)", () => {
  it("asks for a link to the RFP first, with Link as the next step", () => {
    const { send } = seed();
    expect(send()).toMatchObject({ ok: false, message: "Link it to the RFP first, so the expert gets its pages.", next: "link" });
  });

  it("puts one item on the expert's link, with its pages, and the form reads With Kelsey, then Late", () => {
    const { db, form, link, send, work } = seed();
    link();
    const sent = send();
    if (!sent.ok) throw new Error(sent.message);
    const doc = db.select().from(expert_documents).where(eq(expert_documents.expert_document_id, sent.result.expert_document_id)).get()!;
    expect([doc.ask_kind, doc.required_artifact_id]).toEqual(["complete_form", form.required_artifact_id]);
    const qs = db.select().from(sme_questions).where(eq(sme_questions.expert_document_id, doc.expert_document_id)).all();
    expect(qs).toHaveLength(1);
    expect(qs[0]).toMatchObject({ requirement_id: null, status: "awaiting_response", subject: "Attachment D Workforce declaration: fill in and send back" });
    expect(qs[0].body).toContain("Download pages 45-46 of RFP.");
    const w = work();
    expect([w.state, stateWords(w)]).toEqual(["with", "With Kelsey"]);
    const late = work(new Date("2026-11-13T15:00:00.000Z"));
    expect([late.state, stateWords(late)]).toEqual(["late", "Late 1 day"]);
    const page = documentPage(db, doc, tokenOf(sent.result.path), doc.expert_document_id)!;
    expect(page.confirm?.kind).toBe("form");
    expect(page.form).toEqual({ pages: "pages 45-46", file: "RFP" });
  });

  it("has one open send at a time: Take back comes first, and the form keeps its place while it is out", () => {
    const { sam, link, send } = seed();
    link();
    send();
    expect(send(sam.person_id)).toMatchObject({ ok: false, message: "Kelsey Hart has this form. Take it back first.", next: "take_back" });
    expect(link(undefined, undefined, 45, 47)).toMatchObject({ ok: false, next: "take_back" });
  });

  it("a regular send of the same heading to the same expert is still allowed", () => {
    const { db, rfp, kelsey, attD, link, send } = seed();
    link();
    send();
    const again = sendDocument(db, { rfp_id: rfp.rfp_id, target: { heading_requirement_id: attD.requirement_id }, person_id: kelsey.person_id, actor_id: "nikki.parker", now: NOW, ask_kind: "confirm_only" });
    expect(again.ok).toBe(true);
  });
});

describe("the completed copy coming back (D-412)", () => {
  it("is kept unread, answers the item, reads Copy back, and Use this copy knows its form", () => {
    inTmp();
    const { db, rfp, form, other, link, send, work } = seed();
    link();
    const sent = send();
    if (!sent.ok) throw new Error(sent.message);
    const added = addDocumentFile(db, { token: tokenOf(sent.result.path), expert_document_id: sent.result.expert_document_id, file_name: "Attachment D signed.pdf", buffer: PDF, now: NOW });
    if (!added.ok) throw new Error(added.message);
    expect(added.row.status).toBe("kept");
    const q = db.select().from(sme_questions).where(eq(sme_questions.expert_document_id, sent.result.expert_document_id)).get()!;
    expect([q.status, q.answer_text]).toEqual(["answered", "Sent back the completed form: Attachment D signed.pdf."]);
    const w = work();
    expect([w.state, w.copies.map((c) => c.file_name)]).toEqual(["copy_back", ["Attachment D signed.pdf"]]);
    expect(copyChoices(db, rfp.rfp_id, added.row.expert_file_read_id)).toEqual([{ required_artifact_id: form.required_artifact_id, name: form.name, provided: false, best: true }]);
    expect(copyCheck(db, { rfp_id: rfp.rfp_id, expert_file_read_id: added.row.expert_file_read_id, required_artifact_id: other.required_artifact_id })).toMatchObject({
      ok: false,
      message: "“Attachment D signed.pdf” came back for “Attachment D Workforce declaration”. It goes in for that form only.",
    });
  });

  it("after Take back the link takes no copy, and a copy already back stays usable", () => {
    inTmp();
    const { db, rfp, form, link, send, work } = seed();
    link();
    const sent = send();
    if (!sent.ok) throw new Error(sent.message);
    const token = tokenOf(sent.result.path);
    addDocumentFile(db, { token, expert_document_id: sent.result.expert_document_id, file_name: "Attachment D signed.pdf", buffer: PDF, now: NOW });
    expect(takeBackForm(db, { rfp_id: rfp.rfp_id, required_artifact_id: form.required_artifact_id, actor_id: "nikki.parker", now: NOW })).toMatchObject({ ok: true });
    expect(openFormSend(db, rfp.rfp_id, form.required_artifact_id)).toBeUndefined();
    expect(addDocumentFile(db, { token, expert_document_id: sent.result.expert_document_id, file_name: "late.pdf", buffer: PDF, now: NOW })).toMatchObject({ ok: false });
    expect(work().state).toBe("copy_back");
  });

  it("an expert who says it is not theirs hands it back, with who should fill it in", () => {
    const { db, sam, link, send, work } = seed();
    link();
    const sent = send();
    if (!sent.ok) throw new Error(sent.message);
    const q = db.select().from(sme_questions).where(eq(sme_questions.expert_document_id, sent.result.expert_document_id)).get()!;
    const token = tokenOf(sent.result.path);
    expect(saveDocumentAnswer(db, { token, expert_document_id: sent.result.expert_document_id, sme_question_id: q.sme_question_id, answer: "", verdict: "meets", now: NOW })).toMatchObject({ ok: false });
    expect(saveDocumentAnswer(db, { token, expert_document_id: sent.result.expert_document_id, sme_question_id: q.sme_question_id, answer: "Sam Ortiz in Finance", verdict: "not_ours", now: NOW })).toMatchObject({ ok: true });
    const w = work();
    expect([w.state, w.declined]).toEqual(["not_sent", { person: "Kelsey Hart", words: "Sam Ortiz in Finance" }]);
    expect(send(sam.person_id)).toMatchObject({ ok: true });
    expect(work().state).toBe("with");
  });

  it("a form in the bid reads In the bid", () => {
    const { db, form, work } = seed();
    db.update(required_artifacts).set({ provided: true }).where(eq(required_artifacts.required_artifact_id, form.required_artifact_id)).run();
    expect(stateWords(work())).toBe("In the bid");
  });
});
