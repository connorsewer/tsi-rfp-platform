import fs from "node:fs";
import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import { decideProposed, pendingFor } from "@/lib/changes/proposed";
import { openDb, type Db } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { changeRows } from "../changes-view";
import { importEditedDocument, readTaggedDocx } from "../upload";
import { rfpCopyOutcome, rfpKnownWords } from "../upload-lines";
import { readWordExtras } from "../word-extras";
import { buildProposal, letterWriter, proposalSettings, saveProposalSettings, summaryWriter } from "./build";
import { fillProposal, type ProposalFields, type ProposalInput } from "./fill";
import { TEMPLATE_IDS, templatePath } from "./templates";
import { fieldOfTarget, fieldTarget, printedWords, withClient, wordsHash } from "./word-fields";

// D-277: the proposal's own lines a person writes come back from Word as changes, as answers do.

/** The seeded RFP's lead, by the id their name gives. */
const LEAD = "nikki.parker";
const RFP = "5b693d30-acbe-468a-ab5b-bca094fb4b80";
const fields: ProposalFields = {
  response_title: "Revenue recovery for Acme Health",
  client: "Acme Health System",
  rfp_number: "2026-117",
  rfp_title: "Early-Out and Bad Debt Recovery Services",
  submitted_on: "October 19, 2026",
  buyer_name: "Jordan Rivera",
  buyer_title: "Director of Procurement",
  buyer_org: "Acme Health System",
  buyer_address: "100 Main Street",
  buyer_city: "Chicago, IL 60601",
  salutation: "Ms. Rivera",
  outcome: "Lift recoveries while protecting the patient relationship.",
  goal: "",
  contact_name: "Nikki Parker",
  contact_title: "Director, Proposal Management",
  contact_email: "nikki@example.com",
  contact_phone: "215.555.0100",
  lead: "TSI recovers more of Acme's aged balances.",
  summary: "[ClientName] needs a partner that can **recover more**.\n\n• Proven program\n• Compliance first",
  closing_line: "We'd welcome a conversation.",
  closing_headline: "Let's talk",
  signer_name: "",
  signer_title: "",
  letter_body: "",
};

const input = (template: (typeof TEMPLATE_IDS)[number], o: Partial<ProposalInput> = {}): ProposalInput => ({
  template,
  cover: "editorial",
  lockup: "tsi",
  fields,
  client_short: "Acme",
  body: [{ kind: "question", label: "3.1", text: "Describe your history.", answer: { tag: "tsi:r:9281c018-9216-40bc-92c6-03d41211f61d:2:s", alias: "Answer 3.1", text: "Since 1971." } }],
  appendices: [],
  ...o,
});

const words = async (buffer: Buffer) => {
  const xml = await (await JSZip.loadAsync(buffer)).file("word/document.xml")!.async("string");
  return xml.replace(/<w:sdtPr>[\s\S]*?<\/w:sdtPr>/g, "").replace(/<[^>]+>/g, "");
};

describe("the proposal's own lines in tagged controls", () => {
  for (const id of TEMPLATE_IDS)
    it(`${id}: prints the same words and leaves the same placeholders, each line in its control`, async () => {
      const template = fs.readFileSync(templatePath(id));
      const plain = await fillProposal(template, input(id));
      const tagged = await fillProposal(template, input(id, { rfp_id: RFP }));
      expect(await words(tagged.buffer)).toBe(await words(plain.buffer));
      expect(tagged.unfilled).toEqual(plain.unfilled);
      const { lines } = await readTaggedDocx(tagged.buffer);
      const byField = Object.fromEntries(lines.map((l) => [l.tag.field, l]));
      expect(Object.keys(byField).sort()).toEqual([...(id === "debtnext" ? ["closing_headline"] : []), "closing_line", "goal", "lead", "outcome", "salutation", "summary"].sort());
      // Each carries the fingerprint of what it printed; an empty one reads as empty.
      expect(byField.outcome.text).toBe("lift recoveries while protecting the patient relationship");
      expect(byField.outcome.tag.hash).toBe(wordsHash(printedWords("outcome", fields.outcome, "Acme")));
      expect(byField.goal.text).toBe("");
      expect(byField.summary.text).toBe("Acme needs a partner that can **recover more**.\n\n• Proven program\n• Compliance first");
      expect(byField.summary.tag.hash).toBe(wordsHash(byField.summary.text));
    });

  it("keeps an empty summary's guidance in grey to type over, and still lists it as to fill", async () => {
    const template = fs.readFileSync(templatePath("tsi"));
    const tagged = await fillProposal(template, input("tsi", { rfp_id: RFP, fields: { ...fields, summary: "" } }));
    expect(tagged.unfilled.some((u) => /^\[Replace this section/.test(u))).toBe(true);
    const { lines } = await readTaggedDocx(tagged.buffer);
    expect(lines.find((l) => l.tag.field === "summary")?.text).toBe("");
  });

  it("has no lines when a person said the proposal has no summary, but the letter's stay", async () => {
    const tagged = await fillProposal(fs.readFileSync(templatePath("tsi")), input("tsi", { rfp_id: RFP, no_summary: true }));
    const got = (await readTaggedDocx(tagged.buffer)).lines.map((l) => l.tag.field);
    expect(got).not.toContain("summary");
    expect(got).not.toContain("lead");
    expect(got).toContain("outcome");
  });
});

function seed(o: { short?: string; summary?: string; answer?: string } = {}): { db: Db; rfp_id: string } {
  const db: Db = openDb(":memory:");
  const lead = db.insert(S.people).values({ name: "Nikki Parker", title: "Director, Proposals", email: "nikki@example.com" }).returning().get();
  const rfp_id = db
    .insert(S.rfp_opportunities)
    .values({ rfp_name: "Coding Consultant Services", issuer_name: "Rhode Island Health Center Association", client_short_name: o.short ?? "RIHCA", line_of_business: "HCRCM", rfp_lead_id: lead.person_id, lifecycle_state: "drafting" as never })
    .returning()
    .get().rfp_id;
  const q = db.insert(S.requirements).values({ rfp_id, ordinal: 1, requirement_text: "Describe your staffing.", normalized_requirement: "", category: "general", kind: "question", source_label: "4.02" }).returning().get();
  db.insert(S.response_items).values({ rfp_id, requirement_id: q.requirement_id, version: 1, response_text: o.answer ?? "Our coders are certified." }).run();
  const now = proposalSettings(db, rfp_id).settings;
  saveProposalSettings(db, { rfp_id, actor_id: LEAD, choices: { ...now, fields: { ...now.fields, outcome: "Keep coding accurate.", summary: o.summary ?? "[ClientName] needs coding it can **trust**.", lead: "" } } });
  return { db, rfp_id };
}

/** Justine's edits: words replaced in the file's XML, as Word would save them. */
async function edited(buffer: Buffer, edit: (xml: string) => string): Promise<Buffer> {
  const zip = await JSZip.loadAsync(buffer);
  zip.file("word/document.xml", edit(await zip.file("word/document.xml")!.async("string")));
  return zip.generateAsync({ type: "nodebuffer" });
}

describe("an edited copy's lines back on Changes from Word", () => {
  it("brings nothing back from a copy nobody changed", async () => {
    const { db, rfp_id } = seed();
    const { buffer } = await buildProposal(db, rfp_id);
    const r = await importEditedDocument(db, { rfp_id, file_name: "p.docx", buffer, actor_id: LEAD });
    expect(r).toMatchObject({ ok: true, found: 1, changed: 0, lines_changed: 0 });
    expect(r.ok && r.unchanged).toBeGreaterThan(1);
  });

  it("fills a name like “the City” as it reads in each place, and an unedited copy still brings nothing back (D-659)", async () => {
    const { db, rfp_id } = seed({ short: "the City", summary: "[Client Name] needs one partner. TSI will serve [Client Name].", answer: "[ClientName] gets coders. We serve [ClientName] with coders. [0f9d1c52-6a1b-4f0e-9d53-2b7c8e4a1f60] [ClientName] approves." });
    const { buffer } = await buildProposal(db, rfp_id);
    const { lines, items } = await readTaggedDocx(buffer);
    expect(lines.find((l) => l.tag.field === "summary")?.text).toBe("The City needs one partner. TSI will serve the City.");
    expect(items[0].text).toBe("The City gets coders. We serve the City with coders. The City approves.");
    const zip = await JSZip.loadAsync(buffer);
    const headers = (await Promise.all(Object.keys(zip.files).filter((n) => /^word\/header\d+\.xml$/.test(n)).map((n) => zip.file(n)!.async("string")))).join("").replace(/<[^>]+>/g, "");
    expect(headers).toContain("City");
    expect(headers).not.toMatch(/the City/i);
    expect(await importEditedDocument(db, { rfp_id, file_name: "p.docx", buffer, actor_id: LEAD })).toMatchObject({ ok: true, changed: 0 });

    const copy = await edited(buffer, (xml) => xml.replace("We serve the City with coders.", "We serve the City with certified coders."));
    await importEditedDocument(db, { rfp_id, file_name: "p2.docx", buffer: copy, actor_id: LEAD });
    const rows = changeRows(db, pendingFor(db, rfp_id));
    expect(rows).toHaveLength(1);
    expect(rows[0].parts.filter((p) => p.kind === "add").map((p) => p.text.trim())).toEqual(["certified"]);
  });

  it("proposes Justine's new words for the summary and the letter, and accepting saves them as the accepter's", async () => {
    const { db, rfp_id } = seed();
    const { buffer } = await buildProposal(db, rfp_id);
    const copy = await edited(buffer, (xml) =>
      xml
        .replace(">trust<", ">trust, every claim<")
        // D-414: the clause a person typed before is part of the one Letter box now.
        .replace("will keep coding accurate.", "will keep coding accurate and audits clean.")
        // The lead sentence was empty: she typed over its placeholder, so Word drops the placeholder mark.
        .replace(/(<w:tag w:val="tsi:p:[^"]+:lead:[^"]+"\/>(?:(?!<\/w:sdtPr>)[\s\S])*?)<w:showingPlcHdr\/>/, "$1")
        .replace(/\[One or two sentences[^\]]*\]/, "RIHCA gets certified coders from day one."),
    );
    const r = await importEditedDocument(db, { rfp_id, file_name: "Justine.docx", buffer: copy, actor_id: LEAD });
    expect(r).toMatchObject({ ok: true, changed: 3, lines_changed: 3 });
    if (!r.ok) return;
    expect((await rfpCopyOutcome(db, rfp_id, copy, r)).message).toMatch(/^No answer changed, 3 proposal lines changed/);

    const rows = changeRows(db, pendingFor(db, rfp_id));
    expect(rows.map((c) => [c.label, c.question])).toEqual(
      expect.arrayContaining([
        ["Proposal", "Executive summary"],
        ["Proposal", "Letter"],
        ["Proposal", "Executive summary: lead sentence"],
      ]),
    );
    const summary = rows.find((c) => c.question === "Executive summary")!;
    expect(summary).toMatchObject({ target_type: "proposal_field", href: `/rfps/${rfp_id}/drafting/proposal`, current_text: null, lead_in: null, outside: false });
    const letter = rows.find((c) => c.question === "Letter")!;
    expect(letter.parts.filter((p) => p.kind === "add").map((p) => p.text.trim())).toEqual(["and audits clean"]);
    // The bold mark prints as bold in Word, never as asterisks.
    expect(await JSZip.loadAsync(copy).then((z) => z.file("word/document.xml")!.async("string"))).not.toContain("**");
    // The diff reads against what the copy printed: the client's short name, not the token.
    expect(summary.parts.filter((p) => p.kind === "add").map((p) => p.text.trim())).toEqual([", every claim"]);

    for (const row of rows) expect(decideProposed(db, { change_id: row.change_id, decision: "accepted", actor_id: LEAD, rfp_id, seen_version: row.current_version })).toMatchObject({ ok: true, message: "Saved on Draft › Proposal." });
    const after = proposalSettings(db, rfp_id).settings.fields;
    expect(after.summary).toBe("RIHCA needs coding it can **trust, every claim**.");
    expect(after.letter_body).toContain("will keep coding accurate and audits clean.");
    expect(after.letter_body.split("\n\n")).toHaveLength(2);
    expect(after.lead).toBe("RIHCA gets certified coders from day one.");
    expect(summaryWriter(db, rfp_id)).toMatchObject({ by: "person", actor_id: LEAD });
    expect(letterWriter(db, rfp_id)).toMatchObject({ by: "person", actor_id: LEAD });

    // The next copy carries the accepted words and comes back unchanged.
    const again = await buildProposal(db, rfp_id);
    expect(await importEditedDocument(db, { rfp_id, file_name: "p2.docx", buffer: again.buffer, actor_id: LEAD })).toMatchObject({ ok: true, changed: 0 });
  });

  it("says when the letter changed in Signet after the download, and asks for a fresh read", async () => {
    const { db, rfp_id } = seed();
    const { buffer } = await buildProposal(db, rfp_id);
    const copy = await edited(buffer, (xml) => xml.replace("will keep coding accurate.", "will keep every code accurate."));
    await importEditedDocument(db, { rfp_id, file_name: "Justine.docx", buffer: copy, actor_id: LEAD });
    const before = changeRows(db, pendingFor(db, rfp_id))[0];
    expect(before.current_text).toBeNull();

    const now = proposalSettings(db, rfp_id).settings;
    saveProposalSettings(db, { rfp_id, actor_id: "joana.neal", choices: { ...now, fields: { ...now.fields, letter_body: "Thank you for the chance to respond.\n\nRIHCA wants accurate coding." } } });
    const row = changeRows(db, pendingFor(db, rfp_id))[0];
    expect(row.current_text).toBe("Thank you for the chance to respond.\n\nRIHCA wants accurate coding.");
    expect(row.current_version).toBeGreaterThan(before.current_version);
    expect(decideProposed(db, { change_id: row.change_id, decision: "accepted", actor_id: LEAD, rfp_id, seen_version: before.current_version })).toMatchObject({ ok: false, code: "moved_on" });
    expect(decideProposed(db, { change_id: row.change_id, decision: "accepted", actor_id: LEAD, rfp_id, seen_version: row.current_version })).toMatchObject({ ok: true });
    expect(proposalSettings(db, rfp_id).settings.fields.letter_body).toContain("will keep every code accurate.");
  });

  it("rejecting keeps the letter, and another RFP's copy brings nothing to this one", async () => {
    const { db, rfp_id } = seed();
    const was = proposalSettings(db, rfp_id).settings.fields.letter_body;
    const { buffer } = await buildProposal(db, rfp_id);
    const copy = await edited(buffer, (xml) => xml.replace("will keep coding accurate.", "will keep every code accurate."));
    await importEditedDocument(db, { rfp_id, file_name: "Justine.docx", buffer: copy, actor_id: LEAD });
    const row = changeRows(db, pendingFor(db, rfp_id))[0];
    expect(decideProposed(db, { change_id: row.change_id, decision: "rejected", actor_id: LEAD, rfp_id })).toMatchObject({ ok: true, message: "Rejected. The line stays as it was." });
    expect(proposalSettings(db, rfp_id).settings.fields.letter_body).toBe(was);

    const other = db.insert(S.rfp_opportunities).values({ rfp_name: "Other", issuer_name: "Other", line_of_business: "HCRCM", lifecycle_state: "drafting" as never }).returning().get().rfp_id;
    const r = await importEditedDocument(db, { rfp_id: other, file_name: "Justine.docx", buffer: copy, actor_id: LEAD });
    expect(r.ok && r.lines_changed).toBe(0);
  });

  it("lists only what a person changed outside the boxes: not the cover, the letter or a line's own edit", async () => {
    const { db, rfp_id } = seed();
    const rfp = db.select().from(S.rfp_opportunities).all()[0];
    const { buffer } = await buildProposal(db, rfp_id);
    expect((await readWordExtras(buffer, await rfpKnownWords(db, rfp, buffer))).loose).toEqual([]);
    const copy = await edited(buffer, (xml) =>
      xml
        .replace("will keep coding accurate.", "will keep every code accurate.")
        .replace("and to answer questions on pricing, scope, and terms.", "and to answer any question on pricing, scope, and terms.")
        // Word fills in the table of contents when the file opens.
        .replace(/(<w:body>)/, '$1<w:p><w:pPr><w:pStyle w:val="TOC1"/></w:pPr><w:r><w:t>Executive summary 3</w:t></w:r></w:p>'),
    );
    const extras = await readWordExtras(copy, await rfpKnownWords(db, rfp, copy));
    expect(extras.loose.map((l) => l.text)).toHaveLength(1);
    expect(extras.loose[0].text).toContain("answer any question on pricing");
    expect(extras.letter).toBeUndefined();
  });

  it("names its target by the RFP and the line", () => {
    expect(fieldOfTarget(fieldTarget(RFP, "summary"))).toEqual({ rfp_id: RFP, field: "summary" });
    expect(fieldOfTarget(`${RFP}:signer_name`)).toBeNull();
  });
});

describe("withClient (D-659)", () => {
  const at = (text: string, name = "the City") => withClient(text, name);
  it("takes the capital wherever a sentence starts, behind any mark", () => {
    expect(at("**[Client Name]** needs one partner.")).toBe("**The City** needs one partner.");
    expect(at("[[style:lead]] [Client Name] needs one partner.")).toBe("[[style:lead]] The City needs one partner.");
    expect(at("| Who | What |\n| [Client Name] | We serve [Client Name] |")).toBe("| Who | What |\n| The City | We serve the City |");
    expect(at("# [Client Name]\n- [Client Name] pays\n1. [Client Name] signs")).toBe("# The City\n- The City pays\n1. The City signs");
    expect(at("We start in 2027. [Client Name] approves.")).toBe("We start in 2027. The City approves.");
  });
  it("stays small inside a sentence, also after a short form's stop", () => {
    expect(at("In the U.S. [Client Name] is served by Acme Inc. [Client Name] pays.")).toBe("In the U.S. the City is served by Acme Inc. the City pays.");
  });
  it("prints one “the”", () => {
    expect(at("Our team and the [Client Name] team meet. The [Client Name] team decides.")).toBe("Our team and the City team meet. The City team decides.");
  });
  it("prints a name without “the” as it is stored, and leaves the placeholder with no name", () => {
    expect(at("[Client Name] and [Client Name]", "St. Louis")).toBe("St. Louis and St. Louis");
    expect(at("[Client Name] pays", " ")).toBe("[Client Name] pays");
  });
});
