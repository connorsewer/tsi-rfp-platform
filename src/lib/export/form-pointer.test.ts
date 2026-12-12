import fs from "node:fs";
import JSZip from "jszip";
import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import type { Principal } from "@/lib/actions/principal";
import { openDb, type Db } from "@/lib/domain/db";
import { exhibit_ties, requirements, response_items, rfp_exhibits, rfp_opportunities } from "@/lib/domain/schema";
import { FORM_LINE, setDestination } from "@/lib/extract/destinations";
import { exportBuyerDocx } from "./docx";
import { doneCounts } from "@/lib/review/question-done";
import { exportDir } from "./paths";
import { exportPlaces, formPointers } from "./places";
import { buildProposal, proposalBody } from "./proposal/build";
import { fillProposal, type ProposalInput } from "./proposal/fill";
import { templatePath } from "./proposal/templates";
import { submissionChecklist } from "./submission";
import { importEditedDocument } from "./upload";
import { rfpCopyOutcome, rfpKnownWords } from "./upload-lines";
import { appWords, readWordExtras } from "./word-extras";

/**
 * D-426 (Nikki, Oakland 2026-11-06): section 9.0 held one question, sent to the buyer's form, so the
 * proposal left out the question and then the heading with nothing under it. A question sent to the
 * buyer's form now keeps its place with a pointer; the spreadsheet and the portal still leave Word.
 */

const NIKKI: Principal = { person_id: "p-nikki", actor_id: "nikki", role: "writer", via: "button", correlation_id: "c-1" };
const made: string[] = [];
afterAll(() => {
  for (const d of made) fs.rmSync(d, { recursive: true, force: true });
});

function seed() {
  const db: Db = openDb(":memory:");
  const rfp = db.insert(rfp_opportunities).values({ rfp_name: "Collection Agency Services", issuer_name: "Oakland Community College", lifecycle_state: "drafting" }).returning().get();
  const rfp_id = rfp.rfp_id;
  let n = 0;
  const row = (values: Partial<typeof requirements.$inferInsert>) =>
    db.insert(requirements).values({ rfp_id, ordinal: n++, category: "general", kind: "question", requirement_text: "", normalized_requirement: "", ...values }).returning().get();
  const h8 = row({ kind: "heading", heading_level: 1, source_label: "8.0", requirement_text: "Cost Proposal" });
  const q8 = row({ source_label: "#130", requirement_text: "Describe your pricing." });
  const h9 = row({ kind: "heading", heading_level: 1, source_label: "9.0", requirement_text: "Collection Agency Compliance Certification" });
  const q9 = row({ source_label: "#134", requirement_text: "Attachment C – Attach filled out and signed copy." });
  const h10 = row({ kind: "heading", heading_level: 1, source_label: "10.0", requirement_text: "SOC 2 Report" });
  const q10a = row({ source_label: "#137", requirement_text: "Describe your audits." });
  const q10b = row({ source_label: "#138", requirement_text: "Attach the audit form." });
  const h11 = row({ kind: "heading", heading_level: 1, source_label: "11.0", requirement_text: "Pricing sheet" });
  const q11 = row({ source_label: "#140", requirement_text: "Fill in the rates.", answer_slot: { sheet: "Rates", cell: "B2" } });
  for (const q of [q8, q10a]) db.insert(response_items).values({ rfp_id, requirement_id: q.requirement_id, version: 1, status: "approved", response_text: `Answer for ${q.source_label}.` }).run();
  setDestination(db, NIKKI, { rfp_id, requirement_id: q9.requirement_id, destination: "buyer_form" });
  setDestination(db, NIKKI, { rfp_id, requirement_id: q10b.requirement_id, destination: "buyer_form" });
  setDestination(db, NIKKI, { rfp_id, requirement_id: h11.requirement_id, destination: "spreadsheet" });
  return { db, rfp_id, h8, h9, h10, q9, q10a, q10b, q11 };
}

const xmlOf = async (buffer: Buffer) => (await JSZip.loadAsync(buffer)).file("word/document.xml")!.async("string");
const textOf = (xml: string) => xml.replace(/<\/w:p>/g, "\n").replace(/<[^>]+>/g, "").replace(/&apos;/g, "'").replace(/&amp;/g, "&");

describe("a question sent to the buyer's form keeps its section in the Word files (D-426)", () => {
  it("prints the heading, the question and the pointer in the proposal; the spreadsheet still leaves", () => {
    const { db, rfp_id } = seed();
    const body = proposalBody(db, rfp_id, "latest");
    const shape = body.map((b) => (b.kind === "heading" ? `H ${b.text}` : b.kind === "question" ? `Q ${b.label}` : b.kind === "form" ? `F ${b.label} ${b.line}` : b.kind));
    expect(shape).toEqual([
      "H 8.0 Cost Proposal",
      "Q #130",
      "H 9.0 Collection Agency Compliance Certification",
      `F #134 ${FORM_LINE}`,
      "H 10.0 SOC 2 Report",
      "Q #137",
      `F #138 ${FORM_LINE}`,
    ]);
    // The pointer is not an answer: it counts nowhere as one.
    expect(exportPlaces(db, rfp_id).leftOut).toBe(1);
  });

  it("follows a heading set to the buyer's form, and a question printed as its answer only", async () => {
    const { db, rfp_id, h9, q9 } = seed();
    setDestination(db, NIKKI, { rfp_id, requirement_id: q9.requirement_id, destination: null });
    setDestination(db, NIKKI, { rfp_id, requirement_id: h9.requirement_id, destination: "buyer_form" });
    db.update(requirements).set({ question_print: false }).where(eq(requirements.requirement_id, q9.requirement_id)).run();
    const form = proposalBody(db, rfp_id, "latest").find((b) => b.kind === "form");
    expect(form).toMatchObject({ kind: "form", id: q9.requirement_id, answer_only: true, line: FORM_LINE });
    // With the question left out, the label says which form the line is for, and Word upload still reads it as Signet's own.
    const text = textOf(await xmlOf((await buildProposal(db, rfp_id)).buffer));
    expect(text).toContain(`#134 · ${FORM_LINE}`);
    const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get()!;
    expect(appWords(db, rfp)(`#134 · ${FORM_LINE}`)).toBe(true);
  });

  it("writes the pointer as body text with no answer box, and the file counts only the answers", async () => {
    const { db, rfp_id, q9 } = seed();
    const built = await buildProposal(db, rfp_id);
    const xml = await xmlOf(built.buffer);
    const text = textOf(xml);
    expect(text).toContain("9.0 Collection Agency Compliance Certification");
    expect(text).toContain("#134  Attachment C – Attach filled out and signed copy.\nSee the buyer's form.");
    expect(xml).not.toContain(`tsi:r:${q9.requirement_id}`);
    // The pointer is in the template's body text, as an answer's paragraphs are.
    const line = /<w:p\b(?:(?!<\/w:p>)[\s\S])*?See the buyer&apos;s form\.(?:(?!<\/w:p>)[\s\S])*?<\/w:p>|<w:p\b(?:(?!<\/w:p>)[\s\S])*?See the buyer's form\.(?:(?!<\/w:p>)[\s\S])*?<\/w:p>/.exec(xml)?.[0] ?? "";
    expect(line).not.toBe("");
    expect(line).not.toContain("<w:sdt");
    expect(built.questions).toBe(2);
    expect(built.answered).toBe(2);
  });

  it("gives a compliance matrix row that points at the question a page number", async () => {
    const input = {
      template: "tsi",
      cover: "editorial",
      lockup: "tsi",
      fields: Object.fromEntries(["response_title", "client", "rfp_number", "rfp_title", "submitted_on", "buyer_name", "buyer_title", "buyer_org", "buyer_address", "buyer_city", "salutation", "outcome", "goal", "contact_name", "contact_title", "contact_email", "contact_phone", "lead", "summary", "closing_line", "closing_headline", "signer_name", "signer_title"].map((k) => [k, "x"])),
      appendices: [],
      body: [
        { kind: "heading", level: 1, text: "9.0 Certification", id: "h9" },
        { kind: "form", id: "q9", label: "#134", text: "Attach the form.", line: FORM_LINE },
        { kind: "matrix", level: 1, rows: [{ id: "m1", section: "#134", requirement: "Attach the form.", comply: "Yes", where: [{ ref: "#134", target_id: "q9" }], notes: null }] },
      ],
    } as unknown as ProposalInput;
    const { buffer } = await fillProposal(fs.readFileSync(templatePath("tsi")), input);
    const xml = await xmlOf(buffer);
    expect(xml).toMatch(/<w:bookmarkStart w:id="\d+" w:name="_Sigq9"\/>/);
  });

  it("puts the same lines in the approved export, and not under Not yet approved", async () => {
    const { db, rfp_id } = seed();
    made.push(exportDir(rfp_id));
    const text = textOf(await xmlOf(fs.readFileSync(await exportBuyerDocx(db, rfp_id))));
    expect(text).toContain("9.0 Collection Agency Compliance Certification");
    expect(text).toContain(`#134 · Attachment C – Attach filled out and signed copy.\n${FORM_LINE}`);
    expect(text).toContain(`#138 · Attach the audit form.\n${FORM_LINE}`);
    expect(text.slice(text.indexOf("Not yet approved"))).not.toContain("#134");
    expect(text).not.toContain("#140");
  });

  it("comes back from Word with no change and no paragraph to read", async () => {
    const { db, rfp_id } = seed();
    const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get()!;
    expect(appWords(db, rfp)(FORM_LINE)).toBe(true);
    const proposal = (await buildProposal(db, rfp_id)).buffer;
    const r = await importEditedDocument(db, { rfp_id, file_name: "p.docx", buffer: proposal, actor_id: "nikki" });
    expect(r).toMatchObject({ ok: true, changed: 0 });
    if (r.ok) expect((await rfpCopyOutcome(db, rfp_id, proposal, r)).message).not.toContain("outside the answer boxes");
    // The approved export reads its own report lines as loose, as before; the pointer is never one of them.
    made.push(exportDir(rfp_id));
    const approved = fs.readFileSync(await exportBuyerDocx(db, rfp_id));
    const extras = await readWordExtras(approved, await rfpKnownWords(db, rfp, approved));
    expect(extras.loose.map((l) => l.text)).not.toContain(FORM_LINE);
  });
});

describe("Final check names the sections that point to the buyer's form (D-426)", () => {
  it("lists them, never blocks, and is met once a person tied an exhibit to each", () => {
    const { db, rfp_id, q9, q10b } = seed();
    expect(formPointers(db, rfp_id)).toEqual([
      { section: "9.0", tied: false },
      { section: "10.0", tied: false },
    ]);
    const item = () => submissionChecklist(db, rfp_id).find((i) => i.key === "form_pointers");
    expect(item()).toMatchObject({ ok: false, blocking: false, unchecked: true, detail: "2 sections point to the buyer's form: 9.0, 10.0. Check each form goes with the bid." });
    // A form question with no answer is not counted as an open question once its form is tied (as a File upload is).
    const notDone = () => { const c = doneCounts(db, rfp_id); return c.questions - c.done; };
    const before = notDone();
    for (const q of [q9, q10b]) {
      const e = db.insert(rfp_exhibits).values({ rfp_id, version_id: `v-${q.source_label}`, added_by: "t" }).returning().get();
      db.insert(exhibit_ties).values({ rfp_id, exhibit_id: e.exhibit_id, requirement_id: q.requirement_id, tied_by: "t" }).run();
    }
    expect(item()).toMatchObject({ ok: true, detail: "All 2 sections that point to the buyer's form have an exhibit tied: 9.0, 10.0." });
    expect(notDone()).toBe(before - 2);
  });

  it("is not on the list when no question points to the buyer's form", () => {
    const { db, rfp_id, q9, q10b } = seed();
    for (const q of [q9, q10b]) setDestination(db, NIKKI, { rfp_id, requirement_id: q.requirement_id, destination: "word" });
    expect(submissionChecklist(db, rfp_id).some((i) => i.key === "form_pointers")).toBe(false);
  });
});
