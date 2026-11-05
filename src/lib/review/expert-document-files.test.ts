import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import { expert_documents, expert_file_reads, people, requirement_gates, requirements, rfp_opportunities, sme_questions, workflow_events } from "@/lib/domain/schema";
import { touchedRequirementIds } from "@/lib/extract/reread";
import { sendDocument } from "./expert-document";
import { addDocumentFile, documentFiles, documentFileScope, removeDocumentFile } from "./expert-document-files";
import { closeDocument, documentPage, saveDocumentAnswer } from "./expert-document-view";
import { askedByGate } from "./gate-verdicts";
import { smeView } from "./sme-view";

// D-399: a section sent "only confirm" takes the completed form back, kept and never read; its one answer counts on the gates it was sent with.

const NOW = new Date("2026-11-05T22:00:00.000Z");
const PDF = Buffer.from("%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n");

let roots: string[] = [];
const cwd = process.cwd();
afterEach(() => {
  process.chdir(cwd);
  for (const r of roots) fs.rmSync(r, { recursive: true, force: true });
  roots = [];
});
const inTmp = () => {
  const r = fs.mkdtempSync(path.join(os.tmpdir(), "expert-document-files-"));
  roots.push(r);
  process.chdir(r);
};

function seed(ask_kind: "confirm_only" | "answer_and_confirm" = "confirm_only") {
  const db: Db = openDb(":memory:");
  const rfp = db.insert(rfp_opportunities).values({ rfp_name: "Minnesota DCT", issuer_name: "State of Minnesota", lifecycle_state: "drafting", opportunity_owner_id: "nikki.parker", submission_deadline: "2026-11-20T22:00:00.000Z" }).returning().get();
  const kelsey = db.insert(people).values({ name: "Kelsey Hart", department: "HR" }).returning().get();
  let n = 0;
  const row = (kind: string, label: string | null, text: string, level: number | null = null) =>
    db
      .insert(requirements)
      .values({ rfp_id: rfp.rfp_id, ordinal: n++, requirement_text: text, normalized_requirement: text, category: "certification", source_label: label, kind: kind as never, mandatory_level: kind === "instruction" ? "mandatory" : "informational", heading_level: level })
      .returning()
      .get();
  const gate = (r: { requirement_id: string }) =>
    db.insert(requirement_gates).values({ rfp_id: rfp.rfp_id, requirement_id: r.requirement_id, gate_category: "certification", system_classification: "unresolved", system_rationale: "x", confidence: 0.5 }).returning().get();
  const head = row("heading", null, "ATTACHMENT D: RESPONDER FORM Workforce and Equal Pay Declaration Page", 1);
  row("boilerplate", "#243", "This form is required for all businesses executing government contracts.");
  const cert = row("instruction", "#259", "Businesses executing a contract in excess of $100,000 must hold a Workforce Certificate.");
  const certGate = gate(cert);
  const sent = sendDocument(db, { rfp_id: rfp.rfp_id, target: { heading_requirement_id: head.requirement_id }, person_id: kelsey.person_id, actor_id: "nikki.parker", now: NOW, ask_kind });
  if (!sent.ok) throw new Error(sent.message);
  const token = sent.result.path!.replace(/^\/r\//, "");
  const doc = sent.result.document;
  return { db, rfp, kelsey, head, cert, certGate, row, gate, token, doc };
}

describe("the gates an 'only confirm' answer counts on (D-399)", () => {
  it("freezes the section's gate rows when it is sent, so a gate added under the heading later stays open", () => {
    const { db, kelsey, cert, certGate, row, gate, token, doc } = seed();
    expect(doc.covered_requirement_ids).toEqual([cert.requirement_id]);
    const later = gate(row("instruction", "#260", "A gate a person adds under the heading after the send."));
    expect([...askedByGate(db, doc.rfp_id).keys()]).toEqual([certGate.gate_id]);
    const q = db.select().from(sme_questions).where(eq(sme_questions.sme_person_id, kelsey.person_id)).get()!;
    expect(saveDocumentAnswer(db, { token, expert_document_id: doc.expert_document_id, sme_question_id: q.sme_question_id, answer: "", verdict: "meets", now: NOW })).toMatchObject({ ok: true });
    const state = (id: string) => db.select().from(requirement_gates).where(eq(requirement_gates.gate_id, id)).get()?.final_disposition;
    expect([state(certGate.gate_id), state(later.gate_id)]).toEqual(["pass", "unresolved"]);
  });

  it("shows the expert only the gate rows the answer counts on: a later gate is left off the page", () => {
    const { db, cert, row, gate, token, doc } = seed();
    const later = row("instruction", "#260", "A gate a person adds under the heading after the send.");
    gate(later);
    const page = documentPage(db, doc, token, doc.expert_document_id)!;
    const ids = page.sections.flatMap((x) => x.rows.map((r) => r.id));
    expect([ids.includes(cert.requirement_id), ids.includes(later.requirement_id)]).toEqual([true, false]);
  });

  it("reads a send from before the freeze against the section as it is now", () => {
    const { db, certGate, row, gate, doc } = seed();
    db.update(expert_documents).set({ covered_requirement_ids: null }).where(eq(expert_documents.expert_document_id, doc.expert_document_id)).run();
    const later = gate(row("instruction", "#260", "Added later."));
    expect([...askedByGate(db, doc.rfp_id).keys()].sort()).toEqual([certGate.gate_id, later.gate_id].sort());
  });

  it("leaves rows recorded Not a gate out of the frozen list, and asks nothing frozen on a row-by-row send", () => {
    const { db, rfp, head, row } = seed("answer_and_confirm");
    expect(db.select().from(expert_documents).get()?.covered_requirement_ids).toBeNull();
    const choice = row("instruction", "#247", "Workforce Certificate under the name:");
    db.insert(requirement_gates).values({ rfp_id: rfp.rfp_id, requirement_id: choice.requirement_id, gate_category: "staffing", system_classification: "unresolved", system_rationale: "x", confidence: 0.5, final_disposition: "not_a_gate", decided_by: "nikki.parker" }).run();
    const other = db.insert(people).values({ name: "Lisa Reese" }).returning().get();
    const sent = sendDocument(db, { rfp_id: rfp.rfp_id, target: { heading_requirement_id: head.requirement_id }, person_id: other.person_id, actor_id: "nikki.parker", now: NOW, ask_kind: "confirm_only" });
    if (!sent.ok) throw new Error(sent.message);
    expect(sent.result.document.covered_requirement_ids).not.toContain(choice.requirement_id);
  });

  it("keeps the sent heading and the frozen rows on Read again", () => {
    const { db, rfp, head, cert } = seed();
    const kept = touchedRequirementIds(db, rfp.rfp_id);
    expect([kept.has(head.requirement_id), kept.has(cert.requirement_id)]).toEqual([true, true]);
  });
});

describe("files with an 'only confirm' answer (D-399)", () => {
  it("keeps the file with the section's one question, never read, and shows it on the page and on Review", () => {
    inTmp();
    const { db, rfp, kelsey, token, doc } = seed();
    const added = addDocumentFile(db, { token, expert_document_id: doc.expert_document_id, file_name: "Attachment D signed.pdf", buffer: PDF, now: NOW });
    if (!added.ok) throw new Error(added.message);
    expect([added.row.status, added.row.ai_run_id, !!added.row.sent_at]).toEqual(["kept", null, true]);
    const page = documentPage(db, doc, token, doc.expert_document_id)!;
    expect(page.files).toEqual([{ id: added.row.expert_file_read_id, name: "Attachment D signed.pdf" }]);
    // Saved files show on Review before any answer, so a review closed early still shows them.
    const early = smeView(db, rfp.rfp_id).find((r) => r.fromFile)!;
    expect(early.fromFile).toMatchObject({ typed: "", files: [{ name: "Attachment D signed.pdf", kept: true }] });
    // A file never decides the gate: only Kelsey's own verdict does.
    expect(db.select().from(requirement_gates).get()?.final_disposition).toBe("unresolved");
    const q = db.select().from(sme_questions).where(eq(sme_questions.sme_person_id, kelsey.person_id)).get()!;
    saveDocumentAnswer(db, { token, expert_document_id: doc.expert_document_id, sme_question_id: q.sme_question_id, answer: "We hold the Workforce Certificate.", verdict: "meets", now: NOW });
    const row = smeView(db, rfp.rfp_id).find((r) => r.id === q.sme_question_id)!;
    expect(row.fromFile).toMatchObject({ typed: "We hold the Workforce Certificate.", by: "expert", files: [{ name: "Attachment D signed.pdf", kept: true }] });
  });

  it("refuses a file on a row-by-row send, a closed review, another person's link, and past five", () => {
    inTmp();
    const rowByRow = seed("answer_and_confirm");
    expect(addDocumentFile(rowByRow.db, { token: rowByRow.token, expert_document_id: rowByRow.doc.expert_document_id, file_name: "a.pdf", buffer: PDF, now: NOW })).toMatchObject({ ok: false });

    const { db, rfp, token, doc } = seed();
    expect(addDocumentFile(db, { token, expert_document_id: doc.expert_document_id, file_name: "notes.exe", buffer: Buffer.from("MZ"), now: NOW })).toEqual({ ok: false, message: "Signet keeps PDF, Word, Excel and text files. Save the file as one of these, or send it to Nikki." });
    for (let i = 0; i < 5; i++) expect(addDocumentFile(db, { token, expert_document_id: doc.expert_document_id, file_name: `f${i}.pdf`, buffer: PDF, now: NOW })).toMatchObject({ ok: true });
    expect(addDocumentFile(db, { token, expert_document_id: doc.expert_document_id, file_name: "f5.pdf", buffer: PDF, now: NOW })).toEqual({ ok: false, message: "You can add up to 5 files. Remove one to add another." });
    expect(addDocumentFile(db, { token: rowByRow.token, expert_document_id: doc.expert_document_id, file_name: "x.pdf", buffer: PDF, now: NOW })).toMatchObject({ ok: false });
    closeDocument(db, { rfp_id: rfp.rfp_id, expert_document_id: doc.expert_document_id, actor_id: "nikki.parker", now: NOW });
    expect(documentFileScope(db, token, doc.expert_document_id, NOW)).toMatchObject({ ok: false });
  });

  it("takes a removed file off the answer, keeps the stored file, and records who removed it", () => {
    inTmp();
    const { db, kelsey, token, doc } = seed();
    const added = addDocumentFile(db, { token, expert_document_id: doc.expert_document_id, file_name: "draft.pdf", buffer: PDF, now: NOW });
    if (!added.ok) throw new Error(added.message);
    expect(removeDocumentFile(db, { token, expert_document_id: doc.expert_document_id, expert_file_read_id: added.row.expert_file_read_id, now: NOW })).toEqual({ ok: true, message: "Removed draft.pdf. Nikki no longer sees it with your answer." });
    const scope = documentFileScope(db, token, doc.expert_document_id, NOW);
    if ("ok" in scope) throw new Error(scope.message);
    expect(documentFiles(db, scope)).toEqual([]);
    expect(db.select().from(expert_file_reads).get()).toMatchObject({ status: "removed", sent_at: expect.any(String) });
    expect(smeView(db, doc.rfp_id).some((r) => r.fromFile)).toBe(false);
    expect(fs.existsSync(db.select().from(expert_file_reads).get()!.file_path)).toBe(true);
    expect(db.select().from(workflow_events).where(eq(workflow_events.event_type, "sme_question.file_removed")).get()?.actor_id).toBe(kelsey.person_id);
  });
});
