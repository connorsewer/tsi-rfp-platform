import fs from "node:fs";
import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import { decideProposed, pendingFor } from "@/lib/changes/proposed";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { changeRows } from "../changes-view";
import { importEditedDocument } from "../upload";
import { rfpCopyOutcome, rfpKnownWords } from "../upload-lines";
import { appWords, readWordExtras } from "../word-extras";
import { acceptLineWords, buildProposal, confirmLetterWords, letterHeld, letterWriter, proposalSettings, saveDraftedLetter, saveProposalSettings } from "./build";
import { fillProposal, type ProposalFields } from "./fill";
import { introduceCompany, letterTitle, startLetter } from "./letter";
import { TEMPLATE_IDS, TEMPLATES, templatePath } from "./templates";
import { LETTER_OUTSIDE } from "./word-fields";

// D-414: one letter body that Signet drafts and a person owns, out to Word as one box and back as one change.

const textOf = (xml: string) => [...xml.matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>/g)].map((m) => m[1]).join("");
const paragraphs = (xml: string) => (xml.match(/<w:p\b(?:(?!<\/w:p>)[\s\S])*?<\/w:p>/g) ?? []).map(textOf).filter((t) => t.trim());
const docOf = async (buffer: Buffer) => (await JSZip.loadAsync(buffer)).file("word/document.xml")!.async("string");

function seed() {
  const db = openDb(":memory:");
  const rfp_id = db
    .insert(S.rfp_opportunities)
    .values({ rfp_name: "Collection Services", issuer_name: "City of Corvallis", rfx_type: "rfq", line_of_business: "ARM", lifecycle_state: "drafting" as never })
    .returning()
    .get().rfp_id;
  const q = db.insert(S.requirements).values({ rfp_id, ordinal: 1, requirement_text: "Describe your staffing.", normalized_requirement: "", category: "general", kind: "question", source_label: "4.02" }).returning().get();
  db.insert(S.response_items).values({ rfp_id, requirement_id: q.requirement_id, version: 1, response_text: "Our collectors are certified." }).run();
  return { db, rfp_id, q };
}

async function edited(buffer: Buffer, edit: (xml: string) => string, comments?: string): Promise<Buffer> {
  const zip = await JSZip.loadAsync(buffer);
  zip.file("word/document.xml", edit(await zip.file("word/document.xml")!.async("string")));
  if (comments) zip.file("word/comments.xml", `<?xml version="1.0"?><w:comments xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${comments}</w:comments>`);
  return zip.generateAsync({ type: "nodebuffer" });
}

const BODY = "On behalf of Transworld Systems Inc. (TSI), thank you for the opportunity to respond to the Collection Services RFQ.\n\nThe City is working to recover more past-due accounts.";

describe("the letter's starting body", () => {
  it("says the … RFQ, with the RFP's own type, and only the article when the title names its type", () => {
    expect(letterTitle("Collection Services", "RFQ")).toBe("the Collection Services RFQ");
    expect(letterTitle("Request for Proposals for Collection Services", "RFP")).toBe("the Request for Proposals for Collection Services");
    expect(letterTitle("The Collection Services ITB", "ITB")).toBe("the Collection Services ITB");
    expect(letterTitle("", "RFP")).toBe("[RFP / solicitation title]");
  });

  it("introduces the company once, with its short name, and leaves it alone when it already does", () => {
    expect(introduceCompany("On behalf of Transworld Systems Inc., thank you.", "tsi")).toBe("On behalf of Transworld Systems Inc. (TSI), thank you.");
    expect(introduceCompany("On behalf of Transworld Systems Inc. (TSI), thank you.", "tsi")).toBe("On behalf of Transworld Systems Inc. (TSI), thank you.");
    expect(introduceCompany("On behalf of DebtNext Software, LLC, thank you.", "debtnext")).toBe("On behalf of DebtNext Software, LLC, thank you.");
  });

  it("is the template's own two paragraphs, word for word, in every template", async () => {
    for (const id of TEMPLATE_IDS) {
      const xml = await docOf(fs.readFileSync(templatePath(id)));
      const start = startLetter({ template: id, title: "", word: "RFP", client: "", outcome: "", goal: "" }).split("\n\n");
      const own = paragraphs(xml).map((p) => p.replace(/&amp;/g, "&"));
      const at = own.findIndex((p) => p.startsWith("On behalf of "));
      expect(introduceCompany(own[at], id), id).toBe(start[0]);
      expect(own[at + 1], id).toBe(start[1]);
      expect(TEMPLATES[id].company, id).toBe(/^On behalf of (.+?), thank you/.exec(own[at])![1]);
    }
  });

  it("keeps the clauses a person typed before, so a letter on live prints as it did, and counts as theirs", () => {
    const { db, rfp_id } = seed();
    const now = proposalSettings(db, rfp_id).settings;
    saveProposalSettings(db, { rfp_id, actor_id: "nikki.parker", choices: { ...now, fields: { ...now.fields, outcome: "Take over first-party billing.", goal: "recover more revenue." } } });
    const body = proposalSettings(db, rfp_id).settings.fields.letter_body;
    expect(body).toContain("respond to the Collection Services RFQ. The pages that follow lay out how TSI will take over first-party billing.");
    expect(body).toContain("City of Corvallis is working to recover more revenue. This response maps each requirement");
    expect(letterHeld(db, rfp_id)).toBe(true);
    // Saving the page as it stands saves nothing new for the letter.
    const again = proposalSettings(db, rfp_id).settings;
    expect(saveProposalSettings(db, { rfp_id, actor_id: "nikki.parker", choices: again })).toMatchObject({ message: "Nothing changed." });
  });
});

describe("the letter in the branded file", () => {
  const base = (template: (typeof TEMPLATE_IDS)[number], letter_body: string): ProposalFields => ({
    response_title: "", client: "City of Corvallis", rfp_number: "", rfp_title: "Collection Services", submitted_on: "", buyer_name: "", buyer_title: "", buyer_org: "City of Corvallis", buyer_address: "", buyer_city: "",
    salutation: "Evaluation Committee", outcome: "", goal: "", letter_body, contact_name: "", contact_title: "", contact_email: "", contact_phone: "", lead: "", summary: "", closing_line: "", closing_headline: "", signer_name: "", signer_title: "",
  });

  it("puts the body's paragraphs in one Letter box in place of the template's two, and names the company in full only once", async () => {
    for (const id of TEMPLATE_IDS) {
      const body = `${startLetter({ template: id, title: "Collection Services", word: "RFQ", client: "City of Corvallis", outcome: "", goal: "" }).split("\n\n")[0]}\n\nSecond paragraph.\n\nThird paragraph.`;
      const { buffer } = await fillProposal(fs.readFileSync(templatePath(id)), { template: id, cover: "editorial", lockup: "tsi", fields: base(id, body), body: [], appendices: [], rfp_id: "5b693d30-acbe-468a-ab5b-bca094fb4b80" });
      const xml = await docOf(buffer);
      const box = /<w:sdt><w:sdtPr><w:alias w:val="Letter"\/>(?:(?!<\/w:sdt>)[\s\S])*<\/w:sdt>/.exec(xml)?.[0] ?? "";
      expect(paragraphs(box), id).toHaveLength(3);
      expect(xml.includes("is working to [reference"), id).toBe(false);
      const intro = TEMPLATES[id].introduces;
      if (intro) expect(textOf(xml).split(`${intro.name} (${intro.short})`).length - 1, id).toBe(1);
    }
  });

  it("keeps the template's two paragraphs and their clauses when the body is blank", async () => {
    const { buffer } = await fillProposal(fs.readFileSync(templatePath("tsi")), { template: "tsi", cover: "editorial", lockup: "tsi", fields: { ...base("tsi", ""), outcome: "keep revenue moving" }, body: [], appendices: [] });
    expect(textOf(await docOf(buffer))).toContain("how TSI will keep revenue moving.");
  });
});

describe("Signet's draft and a person's letter", () => {
  it("is Signet's until a person changes or confirms it, and a clear hands it back", () => {
    const { db, rfp_id } = seed();
    saveDraftedLetter(db, { rfp_id, body: BODY, drafted: { for: "nikki.parker", answers: 3, ai_run_id: null } });
    expect(letterWriter(db, rfp_id)).toMatchObject({ by: "signet" });
    expect(letterHeld(db, rfp_id)).toBe(false);
    expect(confirmLetterWords(db, { rfp_id, actor_id: "nikki.parker" })).toMatchObject({ ok: true });
    expect(letterWriter(db, rfp_id)).toMatchObject({ by: "person", actor_id: "nikki.parker" });
    expect(letterHeld(db, rfp_id)).toBe(true);
    const now = proposalSettings(db, rfp_id).settings;
    saveProposalSettings(db, { rfp_id, actor_id: "nikki.parker", choices: { ...now, fields: { ...now.fields, letter_body: "" } } });
    expect(letterHeld(db, rfp_id)).toBe(false);
    // An emptied box prints the starting letter again.
    expect(proposalSettings(db, rfp_id).settings.fields.letter_body).toContain("respond to the Collection Services RFQ");
  });
});

describe("switching template", () => {
  it("never saves the old template's letter as a person's words", () => {
    const { db, rfp_id } = seed();
    const now = proposalSettings(db, rfp_id).settings;
    expect(now.template).toBe("tsi");
    // The page (and Ask) send the box as it reads, the TSI start, with the new template.
    expect(saveProposalSettings(db, { rfp_id, actor_id: "nikki.parker", choices: { ...now, template: "uas" } })).toMatchObject({ ok: true });
    expect(letterWriter(db, rfp_id)).toBeNull();
    expect(letterHeld(db, rfp_id)).toBe(false);
    expect(proposalSettings(db, rfp_id).settings.fields.letter_body).toMatch(/^On behalf of University Accounting Service, LLC \(UAS\)/);
  });

  it("clears Signet's draft for the old template, so the new template's start prints and Signet drafts again", () => {
    const { db, rfp_id } = seed();
    saveDraftedLetter(db, { rfp_id, body: BODY, drafted: { for: "nikki.parker", answers: 3, ai_run_id: null } });
    const now = proposalSettings(db, rfp_id).settings;
    expect(saveProposalSettings(db, { rfp_id, actor_id: "nikki.parker", choices: { ...now, template: "uas" } })).toMatchObject({ ok: true });
    expect(proposalSettings(db, rfp_id).settings.fields.letter_body).toMatch(/^On behalf of University Accounting Service, LLC \(UAS\)/);
    expect(letterHeld(db, rfp_id)).toBe(false);
    // A person's own letter stays through a switch.
    const mine = proposalSettings(db, rfp_id).settings;
    saveProposalSettings(db, { rfp_id, actor_id: "nikki.parker", choices: { ...mine, fields: { ...mine.fields, letter_body: "Nikki's letter." } } });
    const after = proposalSettings(db, rfp_id).settings;
    saveProposalSettings(db, { rfp_id, actor_id: "nikki.parker", choices: { ...after, template: "tsi" } });
    expect(proposalSettings(db, rfp_id).settings.fields.letter_body).toBe("Nikki's letter.");
  });
});

describe("the letter back from Word", () => {
  it("stops at the contact block when a person rewrote the authorized sentence", async () => {
    const { db, rfp_id } = seed();
    const { buffer } = await buildProposal(db, rfp_id);
    const copy = await edited(buffer, (xml) => xml.replace(/The individual below is authorized/, "Our president is authorized"));
    const rfp = db.select().from(S.rfp_opportunities).get()!;
    const extras = await readWordExtras(copy, await rfpKnownWords(db, rfp, copy));
    const outside = [...(extras.letter?.before ?? []), ...(extras.letter?.after ?? [])];
    expect(outside.some((t) => t.startsWith("Our president is authorized"))).toBe(true);
    expect(outside.some((t) => /Sincerely/.test(t))).toBe(false);
    expect(outside).toHaveLength(1);
  });

  it("offers words typed beside the Letter box as one letter to choose, never twice, and never by itself", async () => {
    const { db, rfp_id } = seed();
    const { buffer } = await buildProposal(db, rfp_id);
    const copy = await edited(buffer, (xml) => {
      const box = xml.indexOf('<w:alias w:val="Letter"/>');
      const end = xml.indexOf("</w:sdt>", box) + "</w:sdt>".length;
      return `${xml.slice(0, end)}<w:p><w:r><w:t>We look forward to working with the City.</w:t></w:r></w:p>${xml.slice(end)}`;
    });
    const r = await importEditedDocument(db, { rfp_id, file_name: "Barb.docx", buffer: copy, actor_id: "nikki.parker" });
    expect(r).toMatchObject({ ok: true, changed: 1, lines_changed: 1 });
    const [row] = changeRows(db, pendingFor(db, rfp_id));
    expect(row).toMatchObject({ question: "Letter", outside: true, reason: LETTER_OUTSIDE });
    expect(row.parts.filter((p) => p.kind === "add").map((p) => p.text.trim()).join(" ")).toContain("We look forward to working with the City.");
    // Not listed again as words typed outside the boxes.
    expect((await readWordExtras(copy, await rfpKnownWords(db, db.select().from(S.rfp_opportunities).get()!, copy))).loose).toEqual([]);
    // The same file again proposes nothing new.
    expect(await importEditedDocument(db, { rfp_id, file_name: "Barb.docx", buffer: copy, actor_id: "nikki.parker" })).toMatchObject({ ok: true, changed: 0 });

    expect(decideProposed(db, { change_id: row.change_id, decision: "accepted", actor_id: "nikki.parker", rfp_id, seen_version: row.current_version })).toMatchObject({ ok: true });
    const body = proposalSettings(db, rfp_id).settings.fields.letter_body.split("\n\n");
    expect(body).toHaveLength(3);
    expect(body[2]).toBe("We look forward to working with the City.");
  });

  it("puts a comment on the cover or letter on the letter, never on the first answer", async () => {
    const { db, rfp_id, q } = seed();
    const { buffer } = await buildProposal(db, rfp_id);
    const copy = await edited(
      buffer,
      (xml) =>
        xml
          .replace("thank you for the opportunity", `</w:t></w:r><w:commentRangeStart w:id="3"/><w:r><w:t xml:space="preserve">thank you for the opportunity</w:t></w:r><w:commentRangeEnd w:id="3"/><w:r><w:commentReference w:id="3"/></w:r><w:r><w:t xml:space="preserve">`)
          .replace("Our collectors are certified.", `Our collectors are certified.</w:t></w:r><w:commentRangeStart w:id="4"/><w:r><w:t>`),
      `<w:comment w:id="3" w:author="Barb Holt"><w:p><w:r><w:t>Name Kim here.</w:t></w:r></w:p></w:comment><w:comment w:id="4" w:author="Barb Holt"><w:p><w:r><w:t>Say how many.</w:t></w:r></w:p></w:comment>`,
    );
    const extras = await readWordExtras(copy, appWords(db, db.select().from(S.rfp_opportunities).get()!));
    expect(extras.comments.find((c) => c.text === "Name Kim here.")).toMatchObject({ letter: true, on: null, words: "thank you for the opportunity" });
    expect(extras.comments.find((c) => c.text === "Say how many.")).toMatchObject({ on: q.requirement_id });
    const r = await importEditedDocument(db, { rfp_id, file_name: "Barb.docx", buffer: copy, actor_id: "nikki.parker" });
    if (!r.ok) throw new Error(r.message);
    const threads = db.select().from(S.answer_comments).all();
    expect(threads.map((t) => t.body)).toEqual(["Say how many."]);
    const out = await rfpCopyOutcome(db, rfp_id, copy, r);
    expect(out.message).toContain("1 comment on the cover and letter to read");
    expect(out.href).toBe(`/rfps/${rfp_id}/export/changes/${r.document_import_id}`);
  });

  it("brings an older copy's clause back as before, and points to the Letter box once the letter has its own body", async () => {
    const { db, rfp_id } = seed();
    const fields = { ...proposalSettings(db, rfp_id).settings.fields, letter_body: "", outcome: "keep revenue moving" };
    const { buffer } = await fillProposal(fs.readFileSync(templatePath("tsi")), { template: "tsi", cover: "editorial", lockup: "tsi", fields, body: [], appendices: [], rfp_id });
    const copy = await edited(buffer, (xml) => xml.replace(">keep revenue moving<", ">keep every account moving<"));
    const r = await importEditedDocument(db, { rfp_id, file_name: "old.docx", buffer: copy, actor_id: "nikki.parker" });
    expect(r).toMatchObject({ ok: true, changed: 1 });
    const [row] = changeRows(db, pendingFor(db, rfp_id));
    expect(row).toMatchObject({ question: "Letter: what TSI will do", outside: false });
    const now = proposalSettings(db, rfp_id).settings;
    saveProposalSettings(db, { rfp_id, actor_id: "joanna.neal", choices: { ...now, fields: { ...now.fields, letter_body: BODY } } });
    expect(acceptLineWords(db, { rfp_id, field: "outcome", words: "keep every account moving", actor_id: "nikki.parker" })).toMatchObject({ ok: false });
  });
});
