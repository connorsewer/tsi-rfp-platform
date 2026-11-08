import fs from "node:fs";
import { eq } from "drizzle-orm";
import JSZip from "jszip";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { switchMatrix } from "../matrix";
import { importEditedDocument, readTaggedDocx } from "../upload";
import { PLACEHOLDER, parseTag } from "../word-tags";
import { EARLY_DRAFT_NOTE, NO_PERSON_SALUTATION, saveSummaryChoice, summaryOf, summaryPagesIn, summaryRead, summarySaidBy, buildProposal, proposalTitle, cleanChoices, defaultAnswers, placeholderField, proposalBody, proposalDate, proposalOpen, proposalSettings, proposalTakeable, recordProposalDownload, rfpNumber, saveProposalSettings, FIELD_KEYS } from "./build";
import { answerParagraphs, fillProposal, type ProposalFields, type ProposalInput } from "./fill";
import { TEMPLATES, TEMPLATE_IDS, defaultLockup, signersFor, defaultTemplate, lockupPath, templatePath } from "./templates";

const A = "9281c018-9216-40bc-92c6-03d41211f61d";
const empty = Object.fromEntries(FIELD_KEYS.map((k) => [k, ""])) as unknown as ProposalFields;
const full: ProposalFields = {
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
  outcome: "lift recoveries while protecting the patient relationship",
  goal: "reduce aged A/R without harming patient satisfaction",
  contact_name: "Nikki Parker",
  contact_title: "Director, Proposal Management",
  contact_email: "nikki@example.com",
  contact_phone: "215.555.0100",
  lead: "TSI recovers more of Acme's aged balances.",
  summary: "Acme needs a partner that can **recover more**.\n\n• Proven program\n• Compliance first",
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
  fields: full,
  body: [
    { kind: "heading", level: 1, text: "Company background" },
    { kind: "question", label: "3.1", text: "Describe your history.", answer: { tag: `tsi:r:${A}:2:s`, alias: "Answer 3.1", text: "Since 1971 we have served [ClientName].\n\n• One\n• Two\n  • Nested\n\n1. First\n2. Second" } },
  ],
  appendices: ["Certificate of Insurance"],
  ...o,
});

const docOf = async (buffer: Buffer) => {
  const zip = await JSZip.loadAsync(buffer);
  return { zip, xml: await zip.file("word/document.xml")!.async("string") };
};

describe("filling Nikki's templates (D-177)", () => {
  // D-418: the closing page's blue rule was drawn into its background picture, across the logo. It is a border under the logo now.
  for (const id of TEMPLATE_IDS) {
    it(`draws ${id}'s closing rule under the logo, not through it`, async () => {
      const { zip, xml } = await docOf((await fillProposal(fs.readFileSync(templatePath(id)), input(id))).buffer);
      const sections = xml.split("</w:sectPr>");
      const closing = sections[sections.length - 2];
      const paras = closing.match(/<w:p[ >](?:(?!<\/w:p>)[\s\S])*?<\/w:p>|<w:p\/>/g) ?? [];
      const logo = paras.findIndex((p) => p.includes("<wp:inline"));
      expect(logo).toBeGreaterThanOrEqual(0);
      expect(paras[logo + 1]).toMatch(/<w:pBdr><w:top w:val="single"/);
      const last = xml.slice(xml.lastIndexOf("<w:sectPr"));
      const rid = /headerReference[^>]*r:id="(\w+)"/.exec(last)![1];
      const rels = await zip.file("word/_rels/document.xml.rels")!.async("string");
      const header = new RegExp(`Id="${rid}"[^>]*Target="([^"]+)"`).exec(rels)![1];
      const media = /Target="(media\/[^"]+)"/.exec(await zip.file(`word/_rels/${header}.rels`)!.async("string"))![1];
      const { data, info } = await sharp(await zip.file(`word/${media}`)!.async("nodebuffer")).raw().toBuffer({ resolveWithObject: true });
      // Where the rule was (300 dpi, 1.57 in down), the background is one colour.
      const at = (x: number, y: number) => data.subarray((y * info.width + x) * info.channels, (y * info.width + x) * info.channels + 3).join(",");
      expect(new Set([250, 600, 1000].flatMap((x) => [470, 477, 484].map((y) => at(x, y))))).toEqual(new Set([at(100, 100)]));
    });
  }

  for (const id of TEMPLATE_IDS) {
    it(`fills ${id} with nothing left but what nobody said`, async () => {
      const template = fs.readFileSync(templatePath(id));
      const { buffer, unfilled } = await fillProposal(template, input(id));
      // Each appendix's body is the exhibit itself, added in Word.
      expect(unfilled.filter((u) => !u.startsWith("[Appendix content"))).toEqual([]);
      const { zip, xml } = await docOf(buffer);
      const types = await zip.file("[Content_Types].xml")!.async("string");
      expect(types).toContain("wordprocessingml.document.main+xml");
      expect(types).not.toContain("wordprocessingml.template.main+xml");
      const settings = await zip.file("word/settings.xml")!.async("string");
      expect(settings).toContain('<w:updateFields w:val="true"/>');
      expect(settings).not.toContain("attachedTemplate");
      // One cover kept: a section break fewer than the template.
      const before = (await docOf(template)).xml.match(/<w:sectPr\b/g)!.length;
      expect(xml.match(/<w:sectPr\b/g)!.length).toBe(before - 1);
      expect(xml).toContain("Acme Health System");
      expect(xml).toContain("Since 1971 we have served Acme Health System.");
      expect(xml).toContain(`<w:tag w:val="tsi:r:${A}:2:s"/>`);
      expect(xml).toContain("Appendix A: Certificate of Insurance");
      expect(xml).toContain('w:dirty="true"');
      // The grey guidance is gone wherever its part was filled.
      expect(xml).not.toContain("Paste the RFP question here");
    });
  }

  it("leaves a placeholder it has no value for, and reports it", async () => {
    const { unfilled } = await fillProposal(fs.readFileSync(templatePath("tsi")), input("tsi", { fields: { ...full, salutation: "", goal: "" } }));
    expect(unfilled).toContain("[Mr./Ms. Last name]");
    expect(unfilled.some((u) => u.startsWith("[reference the client"))).toBe(true);
  });

  it("drops the appendices when there are no exhibits, and shows an empty answer as a box to write in", async () => {
    const body: ProposalInput["body"] = [{ kind: "question", label: null, text: "Staffing?", answer: { tag: `tsi:r:${A}:0:s`, alias: "Answer", text: "" } }];
    const { xml } = await docOf((await fillProposal(fs.readFileSync(templatePath("debtnext")), input("debtnext", { body, appendices: [] }))).buffer);
    expect(xml).not.toMatch(/Appendix A:/);
    expect(xml).toContain(PLACEHOLDER);
    expect(xml).toContain("<w:showingPlcHdr/>");
  });

  it("puts a sub-brand lockup on the TSI light cover, its height from the image", async () => {
    const { zip } = await docOf((await fillProposal(fs.readFileSync(templatePath("tsi")), input("tsi", { lockup: "hcrcm", lockupPng: fs.readFileSync(lockupPath("hcrcm")) }))).buffer);
    expect(Object.keys(zip.files).some((n) => /media\/lockup-hcrcm\.png$/.test(n))).toBe(true);
    expect(await zip.file("word/_rels/document.xml.rels")!.async("string")).toContain('Id="rIdTsiLockup"');
  });

  it("keeps a signer's name and title lines to the one chosen", async () => {
    const { xml } = await docOf((await fillProposal(fs.readFileSync(templatePath("tsi")), input("tsi", { fields: { ...full, signer_name: "Jeff Mersmann", signer_title: "President, ARM" } }))).buffer);
    expect(xml).toContain("Jeff Mersmann");
    expect(xml).toContain("President, ARM");
    expect(xml).not.toContain("Joel Petersen");
  });

  it("signs with the title as it should read, even where the template prints another", async () => {
    const uas = TEMPLATES.uas.signer;
    const { xml } = await docOf((await fillProposal(fs.readFileSync(templatePath("uas")), input("uas", { fields: { ...full, signer_name: uas.name, signer_title: uas.title } }))).buffer);
    expect(xml).toContain("Patty Peterson");
    expect(xml).toContain("Executive Vice President, UAS");
    expect(xml).not.toContain("President, UAS (a TSI company)");
    // The third proof point.
    expect(xml).toContain("<w:t>55+</w:t>");
    expect(xml).toContain("years in higher education loan servicing");
    expect(signersFor("tsi").find((p) => p.name === "Thad Rooney")?.title).toBe("Executive Vice President, TSI CXBPO");
  });

  it("writes bullets in the template's styles, the last one in its final-bullet look", () => {
    const xml = answerParagraphs("• One\n• Two\n  • Nested").join("");
    expect(xml).toContain("TSIBulletList1");
    expect(xml).toContain("TSIBulletList2-FinalBullet");
    expect(xml).not.toContain("• ");
  });

  it("writes each line as its own paragraph in the answer's style, never a line break (D-280)", () => {
    const paras = answerParagraphs("Litigation\nTSI keeps a network of **attorneys**.\nEach is vetted.");
    expect(paras).toHaveLength(3);
    expect(paras.join("")).not.toContain("<w:br");
    expect(paras.every((p) => p.includes('<w:pStyle w:val="TSIBodyText"/>'))).toBe(true);
  });

  it("writes an answer's headings in TSI Heading 1 and 2, without the marks (D-276)", () => {
    const xml = answerParagraphs("# Qualifications\n\n## Biographies\n\nWords.").join("");
    expect(xml).toContain('<w:pStyle w:val="TSIHeading1"/>');
    expect(xml).toContain('<w:pStyle w:val="TSIHeading2"/>');
    expect(xml).toContain(">Qualifications<");
    expect(xml).not.toContain("#");
  });

  it("writes an answer's Heading 3 in TSI Heading 3 (D-334)", () => {
    const xml = answerParagraphs("## Biographies\n\n### Angela Armstrong\n\nWords.").join("");
    expect(xml).toContain('<w:pStyle w:val="TSIHeading3"/>');
    expect(xml).not.toContain("#");
  });

  it("writes an answer's table in TSI Table and its Lead in TSI Lead, without the marks (D-278)", () => {
    const xml = answerParagraphs("[[style:lead]] Three clients will speak with you.\n\n| Client name | ChristianaCare |\n| Years served | 7 years |\n\n| Role | Lead |\n|---|---|\n| Manager | Jennifer |").join("");
    expect(xml).toContain('<w:pStyle w:val="TSILead"/>');
    expect(xml.match(/<w:tblStyle w:val="TSITable"\/>/g)).toHaveLength(2);
    // Labels and values: no header row, no banding, the label bold navy; a header row repeats on each page.
    expect(xml).toContain('w:firstRow="0" w:lastRow="0" w:firstColumn="0" w:lastColumn="0" w:noHBand="1"');
    expect(xml).toContain('<w:color w:val="001E41"/>');
    expect(xml).toContain("<w:tblHeader/>");
    expect(xml).toContain('<w:pStyle w:val="TSITableHeader"/>');
    expect(xml).not.toMatch(/\||\[\[style/);
  });

  it("names TSI in full once, then by its short name, and the client in full on the letter, then by its short name", async () => {
    const fields = { ...full, client: "Florida Atlantic University College of Medicine", buyer_org: "Florida Atlantic University" };
    const filled = await fillProposal(fs.readFileSync(templatePath("tsi")), input("tsi", { fields, client_short: "FAU College of Medicine" }));
    const { zip, xml } = await docOf(filled.buffer);
    const text = xml.replace(/<[^>]+>/g, "");
    expect(text).toContain("On behalf of Transworld Systems Inc. (TSI), thank you");
    // Only the first: the letter's later lines and the signature keep the name as written.
    expect(text.match(/\(TSI\)/g)).toHaveLength(1);
    expect(text).toContain("Florida Atlantic University College of Medicine is working to");
    expect(text).toContain("Since 1971 we have served FAU College of Medicine.");
    const headers = await Promise.all(Object.keys(zip.files).filter((n) => /^word\/header\d+\.xml$/.test(n)).map((n) => zip.file(n)!.async("string")));
    expect(headers.join("")).toContain("FAU College of Medicine");
    expect(headers.join("")).not.toContain("Florida Atlantic");
    const uas = (await docOf((await fillProposal(fs.readFileSync(templatePath("uas")), input("uas"))).buffer)).xml.replace(/<[^>]+>/g, "");
    expect(uas).toContain("On behalf of University Accounting Service, LLC (UAS), thank you");
  });

  it("prints \"the City\" inside a sentence, with a capital where a sentence starts, and without \"the\" in the header (D-415)", async () => {
    const fields = { ...full, client: "City of Corvallis", summary: "[Client Name] collects utility accounts. TSI reports to [Client Name] each month." };
    const filled = await fillProposal(fs.readFileSync(templatePath("tsi")), input("tsi", { fields, client_short: "the City" }));
    const { zip, xml } = await docOf(filled.buffer);
    const text = xml.replace(/<[^>]+>/g, "");
    expect(text).toContain("The City collects utility accounts. TSI reports to the City each month.");
    const header = (await Promise.all(Object.keys(zip.files).filter((n) => /^word\/header\d+\.xml$/.test(n)).map((n) => zip.file(n)!.async("string")))).join("").replace(/<[^>]+>/g, "");
    expect(header).toContain("City");
    expect(header).not.toContain("the City");
    // With no short name, the header keeps the full name as the buyer writes it, "The" and all.
    const ohio = await fillProposal(fs.readFileSync(templatePath("tsi")), input("tsi", { fields: { ...full, client: "The Ohio State University" } }));
    const ohioZip = (await docOf(ohio.buffer)).zip;
    const ohioHeader = (await Promise.all(Object.keys(ohioZip.files).filter((n) => /^word\/header\d+\.xml$/.test(n)).map((n) => ohioZip.file(n)!.async("string")))).join("").replace(/<[^>]+>/g, "");
    expect(ohioHeader).toContain("The Ohio State University");
  });

  it("says the RFP's type where the template says RFP No.", async () => {
    const filled = await fillProposal(fs.readFileSync(templatePath("tsi")), input("tsi", { rfx_type: "rfq" }));
    const { zip, xml } = await docOf(filled.buffer);
    const header = (await Promise.all(Object.keys(zip.files).filter((n) => /^word\/header\d+\.xml$/.test(n)).map((n) => zip.file(n)!.async("string")))).join("");
    expect(xml.replace(/<[^>]+>/g, "")).toContain("RFQ No. 2026-117");
    expect(xml.replace(/<[^>]+>/g, "")).not.toContain("RFP No.");
    expect(header.replace(/<[^>]+>/g, "")).toContain("RFQ No. 2026-117");
  });

  it("reads what a person typed as the end of the letter's sentences: no doubled stop, no capital mid-sentence", async () => {
    const fields = { ...full, outcome: "Take over medical billing and credentialing.", goal: "Keep revenue moving without avoidable delays." };
    const text = (await docOf((await fillProposal(fs.readFileSync(templatePath("tsi")), input("tsi", { fields }))).buffer)).xml.replace(/<[^>]+>/g, "");
    expect(text).toContain("how TSI will take over medical billing and credentialing.");
    expect(text).toContain("is working to keep revenue moving without avoidable delays. This response");
    expect(text).not.toContain("..");
  });

  it("never puts the buyer on TSI's contact lines when TSI's contact is blank", async () => {
    for (const id of TEMPLATE_IDS) {
      const { buffer, unfilled } = await fillProposal(fs.readFileSync(templatePath(id)), input(id, { fields: { ...full, contact_name: "", contact_title: "" } }));
      const text = (await docOf(buffer)).xml.replace(/<[^>]+>/g, "");
      expect(text, id).not.toContain(`${full.buyer_name}, ${full.buyer_title}`);
      expect(text, id).not.toContain(`[Authorized contact name], ${full.buyer_title}`);
      expect(text.match(/\[Authorized contact name\]/g), id).toHaveLength(2);
      // The letter's To block still names the buyer.
      expect(text, id).toContain(full.buyer_name);
      expect(unfilled, id).toContain("[Authorized contact name]");
    }
  });

  it("leaves RFP No. out of every running header when the RFP has no number", async () => {
    for (const id of TEMPLATE_IDS) {
      const { zip } = await docOf((await fillProposal(fs.readFileSync(templatePath(id)), input(id, { fields: { ...full, rfp_number: "" } }))).buffer);
      const headers = (await Promise.all(Object.keys(zip.files).filter((n) => /^word\/header\d+\.xml$/.test(n)).map((n) => zip.file(n)!.async("string")))).join("").replace(/<[^>]+>/g, "");
      expect(headers, id).not.toContain("[00000]");
      expect(headers, id).not.toContain("RFP No.");
      expect(headers, id).toContain(full.rfp_title);
    }
  });

  it("joins TSI's email and phone on the UAS letter without a bracket when one is blank", async () => {
    const text = (await docOf((await fillProposal(fs.readFileSync(templatePath("uas")), input("uas", { fields: { ...full, contact_email: "" } }))).buffer)).xml.replace(/<[^>]+>/g, "");
    expect(text).not.toContain("[email]  ·  ");
    expect(text).toContain(full.contact_phone);
  });

  it("leaves out the To line and TSI's phone when nobody gave them (D-263)", async () => {
    for (const id of TEMPLATE_IDS) {
      const { buffer, unfilled } = await fillProposal(fs.readFileSync(templatePath(id)), input(id, { fields: { ...full, buyer_name: "", buyer_title: "", contact_phone: "", salutation: NO_PERSON_SALUTATION } }));
      const text = (await docOf(buffer)).xml.replace(/<[^>]+>/g, "");
      expect(text, id).not.toContain("[Contact name]");
      expect(text, id).not.toContain("[phone]");
      expect(text, id).toContain("Dear Evaluation Committee");
      expect(text, id).toContain(full.contact_email);
      expect(unfilled, id).toEqual(unfilled.filter((u) => u.startsWith("[Appendix content")));
    }
  });

  it("lists the executive summary's guidance as still to fill when the summary is blank (D-263)", async () => {
    const { unfilled } = await fillProposal(fs.readFileSync(templatePath("tsi")), input("tsi", { fields: { ...full, summary: "" } }));
    const left = unfilled.find((u) => u.startsWith("[Replace this section"));
    expect(left).toBeDefined();
    expect(placeholderField(left!)).toMatchObject({ field: "summary" });
  });

  it("names every placeholder the templates can leave for a person in words", async () => {
    for (const id of TEMPLATE_IDS) {
      const { unfilled } = await fillProposal(fs.readFileSync(templatePath(id)), input(id, { fields: empty }));
      for (const u of unfilled) expect(placeholderField(u).label, u).not.toBe(u);
    }
  });
});

describe("the RFP title on the proposal (D-263)", () => {
  it("drops the client's name the CRM puts in front, and keeps any other title whole", () => {
    const client = "Rhode Island Health Center Association";
    expect(proposalTitle(`${client} - Coding Consultant Services - Rural Health Transformation Program`, [client])).toBe("Coding Consultant Services - Rural Health Transformation Program");
    expect(proposalTitle("rihca – Coding Consultant Services", [client, "RIHCA"])).toBe("Coding Consultant Services");
    expect(proposalTitle("Coding Consultant Services - Phase 2", [client])).toBe("Coding Consultant Services - Phase 2");
    expect(proposalTitle(client, [client])).toBe(client);
    expect(proposalTitle("Rhode Island Health Center Associations Survey", [client])).toBe("Rhode Island Health Center Associations Survey");
    expect(proposalTitle("Smith-Jones Hospital Billing Services", ["Smith"])).toBe("Smith-Jones Hospital Billing Services");
    expect(proposalTitle("NYC-DOT Traffic Collections", ["NYC"])).toBe("NYC-DOT Traffic Collections");
    expect(proposalTitle("NYC: Traffic Collections", ["NYC"])).toBe("Traffic Collections");
  });
});

describe("the template an RFP starts on", () => {
  it("goes by entity, then line of business; UAS is loan servicing", () => {
    expect(defaultTemplate({ entity: "DEBTNEXT", line_of_business: "ARM" })).toBe("debtnext");
    expect(defaultTemplate({ entity: null, line_of_business: "LOAN_SERVICING" })).toBe("uas");
    expect(defaultTemplate({ entity: "TSI_CANADA", line_of_business: "OTHER" })).toBe("tsi_canada");
    expect(defaultTemplate({ entity: "TSI", line_of_business: "HCRCM" })).toBe("tsi");
    expect(defaultLockup("HCRCM")).toBe("hcrcm");
    expect(defaultLockup("OTHER")).toBe("tsi");
  });

  it("reads the number and the date the way the template wants them", () => {
    expect(rfpNumber("RFP 26-26")).toBe("26-26");
    expect(rfpNumber("RFP No. 2026-117")).toBe("2026-117");
    expect(rfpNumber("BID-77")).toBe("BID-77");
    expect(rfpNumber(null)).toBe("");
    expect(proposalDate("2026-10-20T03:00:00.000Z", "America/Chicago")).toBe("October 19, 2026");
    expect(proposalDate(null, null)).toBe("");
  });

  it("opens from Draft on, and defaults to approved answers at Submit", () => {
    expect(proposalOpen("planning")).toBe(false);
    expect(proposalOpen("pursue_approved")).toBe(false);
    expect(proposalOpen("drafting")).toBe(true);
    expect(proposalOpen("won_closed")).toBe(true);
    expect(defaultAnswers("drafting")).toBe("latest");
    expect(defaultAnswers("submission_ready")).toBe("approved");
  });

  it("keeps only allowed choices from a saved event", () => {
    expect(cleanChoices({ template: "nope", cover: "full_bleed", fields: { lead: "x", junk: "y" } })).toEqual({ template: undefined, cover: "full_bleed", lockup: undefined, answers: undefined, fields: { lead: "x" } });
  });
});

function seed(o: { state?: string } = {}) {
  const db: Db = openDb(":memory:");
  const lead = db.insert(S.people).values({ name: "Nikki Parker", title: "Director, Proposals", email: "nikki@example.com", phone: "215.555.0100" }).returning().get();
  const rfp = db
    .insert(S.rfp_opportunities)
    .values({ rfp_name: "Collections Services", issuer_name: "Saskatchewan Government Insurance", solicitation_number: "RFP 26-26", line_of_business: "HCRCM", rfp_lead_id: lead.person_id, lifecycle_state: (o.state ?? "drafting") as never, submission_deadline: "2026-10-19T21:00:00.000Z", submission_timezone: "America/Regina" })
    .returning()
    .get();
  const row = (ordinal: number, values: Partial<typeof S.requirements.$inferInsert>) =>
    db.insert(S.requirements).values({ rfp_id: rfp.rfp_id, ordinal, requirement_text: "", normalized_requirement: "", category: "general", ...values }).returning().get();
  row(0, { kind: "heading", heading_level: 1, requirement_text: "Company" });
  const q1 = row(1, { requirement_text: "Provide an executive summary.", source_label: "4.01" });
  const q2 = row(2, { requirement_text: "Describe your staffing.", source_label: "4.02" });
  row(3, { kind: "heading", heading_level: 1, requirement_text: "Pricing" });
  row(4, { kind: "instruction", requirement_text: "Use the price form." });
  const q3 = row(5, { requirement_text: "Describe security.", source_label: "4.03" });
  db.insert(S.response_items).values({ rfp_id: rfp.rfp_id, requirement_id: q1.requirement_id, version: 1, response_text: `We **recover more**. [${A}]` }).run();
  db.insert(S.response_items).values({ rfp_id: rfp.rfp_id, requirement_id: q2.requirement_id, version: 2, status: "approved", response_text: "Our team:\n\n• Collectors\n• Supervisors\n  • Quality leads\n\n1. Hire\n2. Train" }).run();
  db.insert(S.required_artifacts).values({ rfp_id: rfp.rfp_id, name: "Certificate of Insurance", kind: "document", timing: "with_bid" }).run();
  db.insert(S.required_artifacts).values({ rfp_id: rfp.rfp_id, name: "Price form", kind: "form", timing: "with_bid" }).run();
  db.insert(S.required_artifacts).values({ rfp_id: rfp.rfp_id, name: "Bond", kind: "document", timing: "on_award" }).run();
  return { db, rfp_id: rfp.rfp_id, q1, q2, q3, lead };
}

describe("an RFP's proposal", () => {
  it("fills from what the app knows", () => {
    const { db, rfp_id } = seed();
    const { settings } = proposalSettings(db, rfp_id);
    expect(settings.template).toBe("tsi");
    expect(settings.lockup).toBe("hcrcm");
    expect(settings.cover).toBe("editorial");
    expect(settings.answers).toBe("latest");
    expect(settings.fields).toMatchObject({
      client: "Saskatchewan Government Insurance",
      buyer_org: "Saskatchewan Government Insurance",
      rfp_number: "26-26",
      rfp_title: "Collections Services",
      submitted_on: "October 19, 2026",
      contact_name: "Nikki Parker",
      contact_title: "Director, Proposals",
      contact_email: "nikki@example.com",
      signer_name: "Joel Petersen",
      // The RFP's own executive summary answer, without its citation marker.
      summary: "We **recover more**.",
    });
  });

  it("takes TSI's contact from the CRM's deal owner, with their details from People", () => {
    const { db, rfp_id } = seed();
    db.insert(S.people).values({ name: "Justine Mathews", title: "Vice President, Sales", email: "justine@example.com", phone: "678.555.0100" }).run();
    const crm = (owner: string) =>
      db.insert(S.zoho_rfp_records).values({ zoho_record_id: "z1", rfp_id, row: { "Deal Owner": owner } }).onConflictDoUpdate({ target: S.zoho_rfp_records.zoho_record_id, set: { row: { "Deal Owner": owner } } }).run();
    crm("Justine Mathews, Michael Orefice");
    expect(proposalSettings(db, rfp_id).settings.fields).toMatchObject({ contact_name: "Justine Mathews", contact_title: "Vice President, Sales", contact_email: "justine@example.com", contact_phone: "678.555.0100" });
    // Someone People doesn't have yet: the name, and the rest for a person to fill.
    crm("Barb Lucas");
    expect(proposalSettings(db, rfp_id).settings.fields).toMatchObject({ contact_name: "Barb Lucas", contact_title: "", contact_email: "", contact_phone: "" });
    // A contact a person typed stays theirs.
    saveProposalSettings(db, { rfp_id, actor_id: "nikki.parker", choices: { fields: { contact_name: "Nikki Parker", contact_title: "Director, Proposals", contact_email: "nikki@example.com", contact_phone: "215.555.0100" } } });
    expect(proposalSettings(db, rfp_id).settings.fields.contact_name).toBe("Nikki Parker");
  });

  it("addresses the letter to the contact the RFP names, else the CRM's, never a generic one", () => {
    const { db, rfp_id } = seed();
    const blank = { buyer_name: "", buyer_title: "", buyer_address: "", buyer_city: "" };
    db.insert(S.zoho_rfp_records).values({ zoho_record_id: "z1", rfp_id, row: { "RFP Contact": "Generic Contact" } }).run();
    // D-263, Nikki: no named person, so the letter opens "Dear Evaluation Committee"; a named one is for a person to greet.
    expect(proposalSettings(db, rfp_id).settings.fields).toMatchObject({ ...blank, salutation: "Evaluation Committee" });
    db.update(S.zoho_rfp_records).set({ row: { "RFP Contact": "Nikki Bradshaw" } }).run();
    expect(proposalSettings(db, rfp_id).settings.fields).toMatchObject({ ...blank, buyer_name: "Nikki Bradshaw", salutation: "" });
    const read = (field_name: string, value: string, status: "found" | "missing" = "found") =>
      db.insert(S.extracted_fields).values({ rfp_id, field_name, extracted_value: value, normalized_value: value, confidence: 0.9, status }).run();
    read("buyer_contact_name", "Dana Ortiz");
    read("buyer_contact_title", "Purchasing Agent");
    read("buyer_address", "777 Glades Road");
    read("buyer_city", "Boca Raton, FL 33431");
    expect(proposalSettings(db, rfp_id).settings.fields).toMatchObject({ buyer_name: "Dana Ortiz", buyer_title: "Purchasing Agent", buyer_address: "777 Glades Road", buyer_city: "Boca Raton, FL 33431" });    // A line a person clears stays out of the letter; the contact doesn't fill it again.
    saveProposalSettings(db, { rfp_id, actor_id: "nikki.parker", choices: { fields: { ...proposalSettings(db, rfp_id).settings.fields, buyer_title: "" } } });
    expect(proposalSettings(db, rfp_id).settings.fields).toMatchObject({ buyer_name: "Dana Ortiz", buyer_title: "", buyer_address: "777 Glades Road" });
  });

  it("lays the response out in the RFP's order with its headings, questions only, exhibits sent with the bid", async () => {
    const { db, rfp_id } = seed();
    const body = proposalBody(db, rfp_id, "latest");
    expect(body.map((b) => (b.kind === "heading" ? `H${b.level} ${b.text}` : "label" in b ? b.label : b.kind))).toEqual(["H1 Company", "4.01", "4.02", "H1 Pricing", "4.03"]);
    const approved = proposalBody(db, rfp_id, "approved").filter((b) => b.kind === "question");
    expect(approved.map((b) => b.kind === "question" && parseTag(b.answer.tag)?.version)).toEqual([0, 2, 0]);
    const built = await buildProposal(db, rfp_id);
    expect(built).toMatchObject({ questions: 3, answered: 2, appendices: 1, file_name: "Saskatchewan Government Insurance - RFP 26-26 - proposal.docx" });
  });

  it("writes the RFP's headings at their own Word levels with their numbers, a bulleted question in TSI Question Bullet (Nikki, FAU)", async () => {
    const { db, rfp_id } = seed();
    const file = db.insert(S.package_items).values({ rfp_id, source_type: "manual_upload", original_filename: "fau.pdf", normalized_display_name: "fau.pdf", captured_by: "nikki.parker", storage_reference: "unused/fau.pdf", document_type: "solicitation" }).returning().get().package_item_id;
    const passage = (passage_id: string, style: Record<string, unknown>) => db.insert(S.document_passages).values({ passage_id, package_item_id: file, rfp_id, ordinal: 0, shape: "list_item", text: "x", page: 1, locator: "page 1", anchor: [], style, char_count: 1 }).run();
    passage("pb", { bullet: true });
    passage("pn", {});
    const row = (ordinal: number, values: Partial<typeof S.requirements.$inferInsert>) => db.insert(S.requirements).values({ rfp_id, ordinal, requirement_text: "", normalized_requirement: "", category: "general", ...values }).run();
    row(10, { kind: "heading", heading_level: 4, requirement_text: "Provider Credentialing and Enrollment Services", source_label: "3" });
    row(11, { kind: "heading", heading_level: 4, requirement_text: "Initial Credentialing", source_label: "3.1" });
    row(12, { requirement_text: "Collect and verify provider credentialing documentation.", passage_ids: ["pb"] });
    row(13, { requirement_text: "Describe your onboarding.", source_label: "3.1.2", passage_ids: ["pn"] });
    const body = proposalBody(db, rfp_id, "latest");
    expect(body.slice(5).map((b) => (b.kind === "heading" ? `H${b.level} ${b.text}` : `${b.kind === "question" && b.bullet ? "• " : ""}${"text" in b ? b.text : b.kind}`))).toEqual([
      "H4 3 Provider Credentialing and Enrollment Services",
      "H5 3.1 Initial Credentialing",
      "• Collect and verify provider credentialing documentation.",
      "Describe your onboarding.",
    ]);
    const { xml } = await docOf((await buildProposal(db, rfp_id)).buffer);
    // The style of the paragraph holding these words.
    const styleOf = (words: string) => {
      const at = xml.indexOf(words);
      return /<w:pStyle w:val="([^"]+)"\/>/.exec(xml.slice(Math.max(xml.lastIndexOf("<w:p>", at), xml.lastIndexOf("<w:p ", at)), at))?.[1];
    };
    expect(styleOf(">Company<")).toBe("Heading1");
    // D-265: no "Proposal response" heading; the first Heading 1 starts the response's page by its style, as the next one does.
    expect(xml).not.toMatch(/>Proposal response</i);
    const pPrOf = (words: string) => xml.slice(Math.max(xml.lastIndexOf("<w:p>", xml.indexOf(words)), xml.lastIndexOf("<w:p ", xml.indexOf(words))), xml.indexOf(words));
    expect(pPrOf(">Company<")).not.toContain("pageBreakBefore");
    expect(pPrOf(">Pricing<")).not.toContain("pageBreakBefore");
    expect(styleOf("3 Provider Credentialing")).toBe("Heading4");
    expect(styleOf("3.1 Initial Credentialing")).toBe("Heading5");
    expect(styleOf("Collect and verify provider")).toBe("TSIQuestionBullet");
    expect(styleOf("Describe your onboarding.")).toBe("TSIQuestionwithoutNumber");
    // Nikki's Heading 4: Poppins 11 pt bold, not the template's small Times New Roman.
    const styles = await (await JSZip.loadAsync((await buildProposal(db, rfp_id)).buffer)).file("word/styles.xml")!.async("string");
    const h4 = /<w:style\b[^>]*w:styleId="Heading4"[\s\S]*?<\/w:style>/.exec(styles)![0];
    expect(h4).toContain('w:ascii="Poppins"');
    expect(h4).toContain("<w:b/>");
    expect(h4).toContain('<w:sz w:val="22"/>');
    expect(h4).not.toContain("Times New Roman");
  });

  it("prints the RFP's \"5.\" and \"A.\" as the RFP does, and no box where the PDF had a bullet glyph (Nikki, RIHCA)", async () => {
    const { db, rfp_id } = seed();
    const file = db.insert(S.package_items).values({ rfp_id, source_type: "manual_upload", original_filename: "rihca.pdf", normalized_display_name: "rihca.pdf", captured_by: "nikki.parker", storage_reference: "unused/rihca.pdf", document_type: "solicitation" }).returning().get().package_item_id;
    const passage = (passage_id: string, text: string, label: string, body_start: number) => db.insert(S.document_passages).values({ passage_id, package_item_id: file, rfp_id, ordinal: 0, shape: "paragraph", text, label, body_start, page: 3, locator: "page 3", anchor: [], style: {}, char_count: text.length }).run();
    passage("p5", "5. Proposal Requirements Interested vendors must submit the following:", "5", 3);
    passage("pA", "A. Organizational Overview \uf0b7 Description of the organization.", "A", 3);
    passage("pB", "(b) Qualifications", "b", 4);
    const row = (ordinal: number, values: Partial<typeof S.requirements.$inferInsert>) => db.insert(S.requirements).values({ rfp_id, ordinal, requirement_text: "", normalized_requirement: "", category: "general", ...values }).run();
    // Split as Nikki did: the heading and the row under it keep the RFP's passage.
    row(10, { kind: "heading", heading_level: 1, requirement_text: "Proposal Requirements", source_label: "5", passage_ids: ["p5"] });
    row(11, { kind: "heading", heading_level: 2, requirement_text: "Organizational Overview \uf0b7", source_label: "A", passage_ids: ["pA"] });
    row(12, { requirement_text: "Description of the organization.", passage_ids: ["pA"] });
    row(13, { requirement_text: "Describe your consultants' credentials.", source_label: "b", passage_ids: ["pB"] });
    // A heading a person added by hand prints its label as stored.
    row(14, { kind: "heading", heading_level: 1, requirement_text: "Pricing Notes", source_label: "6" });
    row(15, { requirement_text: "Describe your rates.", source_label: "6.1" });
    const body = proposalBody(db, rfp_id, "latest");
    expect(body.slice(5).map((b) => (b.kind === "heading" ? `H${b.level} ${b.text}` : b.kind === "question" ? [b.label, b.text].filter(Boolean).join("  ") : "text" in b ? b.text : b.kind))).toEqual([
      "H1 5. Proposal Requirements",
      "H2 A. Organizational Overview",
      "Description of the organization.",
      "(b)  Describe your consultants' credentials.",
      "H1 6 Pricing Notes",
      "6.1  Describe your rates.",
    ]);
    const { xml } = await docOf((await buildProposal(db, rfp_id)).buffer);
    expect(xml).toContain(">5. Proposal Requirements<");
    expect(xml).toContain(">A. Organizational Overview<");
    expect(xml).not.toMatch(/[\ue000-\uf8ff]/);
  });

  it("brings an answer's tables and Lead back from Word unchanged (D-278)", async () => {
    const { db, rfp_id, q2 } = seed();
    const text = "[[style:lead]] Three clients will speak with you.\n\n| Client name | ChristianaCare |\n| Years served | **7** years |\n\n| Role | Lead |\n|---|---|\n| Manager | Jennifer<br>MacDonald |";
    db.insert(S.response_items).values({ rfp_id, requirement_id: q2.requirement_id, version: 3, status: "approved", response_text: text }).run();
    const { buffer } = await buildProposal(db, rfp_id);
    const { items } = await readTaggedDocx(buffer);
    expect(items.find((i) => i.tag.target_id === q2.requirement_id)?.text).toBe(text);
    expect(await importEditedDocument(db, { rfp_id, file_name: "p.docx", buffer, actor_id: "nikki" })).toMatchObject({ ok: true, changed: 0 });
  });

  it("comes back from Word unchanged, lists and all, and an edit comes back as a change", async () => {
    const { db, rfp_id, q2 } = seed();
    const { buffer } = await buildProposal(db, rfp_id);
    const { items } = await readTaggedDocx(buffer);
    expect(items.find((i) => i.tag.target_id === q2.requirement_id)?.text).toBe("Our team:\n\n• Collectors\n• Supervisors\n  • Quality leads\n\n1. Hire\n2. Train");
    const same = await importEditedDocument(db, { rfp_id, file_name: "p.docx", buffer, actor_id: "nikki" });
    expect(same).toMatchObject({ ok: true, found: 3, changed: 0 });

    const zip = await JSZip.loadAsync(buffer);
    const xml = await zip.file("word/document.xml")!.async("string");
    zip.file("word/document.xml", xml.replace(">Supervisors<", ">Team supervisors<"));
    const edited = await importEditedDocument(db, { rfp_id, file_name: "p2.docx", buffer: await zip.generateAsync({ type: "nodebuffer" }), actor_id: "nikki" });
    expect(edited).toMatchObject({ ok: true, changed: 1 });
  });

  it("comes back from Word unchanged with the compliance matrix in it (D-298)", async () => {
    const { db, rfp_id } = seed();
    switchMatrix(db, { person_id: "p-nikki", actor_id: "nikki", role: "writer", via: "button", correlation_id: "c" }, { rfp_id, on: true });
    // An empty matrix isn't written at all, so every row goes in.
    db.update(S.requirements).set({ matrix_print: true }).where(eq(S.requirements.rfp_id, rfp_id)).run();
    const { buffer } = await buildProposal(db, rfp_id);
    const xml = await (await JSZip.loadAsync(buffer)).file("word/document.xml")!.async("string");
    expect(xml).toContain("Compliance Matrix");
    expect(await importEditedDocument(db, { rfp_id, file_name: "p.docx", buffer, actor_id: "nikki" })).toMatchObject({ ok: true, found: 3, changed: 0 });
  });

  it("leaves a question's words and label out when a writer said so, keeps its answer in place, and comes back from Word unchanged (D-342)", async () => {
    const { db, rfp_id, q2 } = seed();
    db.update(S.requirements).set({ question_print: false }).where(eq(S.requirements.requirement_id, q2.requirement_id)).run();
    const body = proposalBody(db, rfp_id, "latest");
    expect(body.map((b) => (b.kind === "heading" ? `H${b.level} ${b.text}` : b.kind === "question" ? `${b.label}${b.answer_only ? " answer only" : ""}` : b.kind))).toEqual(["H1 Company", "4.01", "4.02 answer only", "H1 Pricing", "4.03"]);
    const { buffer } = await buildProposal(db, rfp_id);
    const xml = await (await JSZip.loadAsync(buffer)).file("word/document.xml")!.async("string");
    expect(xml).not.toContain("Describe your staffing.");
    expect(xml).not.toContain(">4.02");
    expect(xml).toContain("Provide an executive summary.");
    expect(xml.indexOf(">Company<")).toBeLessThan(xml.indexOf(">Collectors<"));
    expect(xml.indexOf(">Collectors<")).toBeLessThan(xml.indexOf(">Pricing<"));
    expect(await importEditedDocument(db, { rfp_id, file_name: "p.docx", buffer, actor_id: "nikki" })).toMatchObject({ ok: true, found: 3, changed: 0 });
  });

  it("starts the response on a new page when an answer printed without its question comes first (D-342)", async () => {
    const { db, rfp_id, q1, q2 } = seed();
    // No headings, and the summary question gone: 4.02's answer is the response's first block.
    db.delete(S.requirements).where(eq(S.requirements.kind, "heading")).run();
    db.delete(S.response_items).where(eq(S.response_items.requirement_id, q1.requirement_id)).run();
    db.delete(S.requirements).where(eq(S.requirements.requirement_id, q1.requirement_id)).run();
    db.update(S.requirements).set({ question_print: false }).where(eq(S.requirements.requirement_id, q2.requirement_id)).run();
    const { buffer } = await buildProposal(db, rfp_id);
    const xml = await (await JSZip.loadAsync(buffer)).file("word/document.xml")!.async("string");
    const words = xml.indexOf(">Our team:<");
    const sdt = xml.lastIndexOf("<w:sdt>", words);
    expect(sdt).toBeGreaterThan(0);
    expect(xml.slice(sdt, words)).toMatch(/<w:pPr><w:pStyle [^>]*\/><w:pageBreakBefore\/>/);
  });

  it("starts the page above an answer printed without its question that opens with a table (D-342)", async () => {
    const { db, rfp_id, q1, q2 } = seed();
    db.delete(S.requirements).where(eq(S.requirements.kind, "heading")).run();
    db.delete(S.response_items).where(eq(S.response_items.requirement_id, q1.requirement_id)).run();
    db.delete(S.requirements).where(eq(S.requirements.requirement_id, q1.requirement_id)).run();
    db.update(S.requirements).set({ question_print: false }).where(eq(S.requirements.requirement_id, q2.requirement_id)).run();
    db.update(S.response_items).set({ response_text: "| Role | Count |\n| --- | --- |\n| Collectors | 12 |" }).where(eq(S.response_items.requirement_id, q2.requirement_id)).run();
    const { buffer } = await buildProposal(db, rfp_id);
    const xml = await (await JSZip.loadAsync(buffer)).file("word/document.xml")!.async("string");
    const sdt = xml.indexOf("<w:sdtContent><w:tbl");
    expect(sdt).toBeGreaterThan(0);
    // The break sits on its own paragraph just before the answer, never inside the table's first cell.
    expect(xml.slice(xml.lastIndexOf("<w:p>", sdt), sdt)).toMatch(/^<w:p><w:pPr><w:pageBreakBefore\/><\/w:pPr><\/w:p><w:sdt>/);
    expect(xml.slice(sdt, xml.indexOf("</w:tbl>", sdt))).not.toContain("pageBreakBefore");
  });

  it("gives a matrix row the page of an answer printed without its question (D-342)", async () => {
    const { db, rfp_id, q2 } = seed();
    switchMatrix(db, { person_id: "p-nikki", actor_id: "nikki", role: "writer", via: "button", correlation_id: "c" }, { rfp_id, on: true });
    db.update(S.requirements).set({ matrix_print: true }).where(eq(S.requirements.rfp_id, rfp_id)).run();
    db.update(S.requirements).set({ question_print: false }).where(eq(S.requirements.requirement_id, q2.requirement_id)).run();
    const { buffer } = await buildProposal(db, rfp_id);
    const xml = await (await JSZip.loadAsync(buffer)).file("word/document.xml")!.async("string");
    const ref = /PAGEREF (\S+) \\h/g;
    const names = [...xml.matchAll(ref)].map((m) => m[1]);
    expect(names.length).toBeGreaterThan(0);
    for (const n of names) expect(xml, n).toContain(`w:name="${n}"`);
    expect(await importEditedDocument(db, { rfp_id, file_name: "p.docx", buffer, actor_id: "nikki" })).toMatchObject({ ok: true, found: 3, changed: 0 });
  });

  it("keeps only what a person changed, so the app's own values keep flowing", () => {
    const { db, rfp_id, lead } = seed();
    const { settings } = proposalSettings(db, rfp_id);
    const r = saveProposalSettings(db, { rfp_id, actor_id: "nikki", choices: { ...settings, cover: "full_bleed", fields: { ...settings.fields, buyer_name: "Jordan Rivera", signer_name: "Thad Rooney", signer_title: "" } } });
    expect(r.ok).toBe(true);
    db.update(S.people).set({ email: "nikki.parker@example.com" }).where(eq(S.people.person_id, lead.person_id)).run();
    const after = proposalSettings(db, rfp_id).settings;
    expect(after.cover).toBe("full_bleed");
    expect(after.fields.buyer_name).toBe("Jordan Rivera");
    expect(after.fields.signer_name).toBe("Thad Rooney");
    expect(saveProposalSettings(db, { rfp_id, actor_id: "nikki", choices: after }).message).toBe("Nothing changed.");
  });

  it("doesn't let a signer from another brand sign", () => {
    const { db, rfp_id } = seed();
    saveProposalSettings(db, { rfp_id, actor_id: "nikki", choices: { template: "debtnext", fields: { signer_name: "Joel Petersen" } } });
    const { settings } = proposalSettings(db, rfp_id);
    expect(settings.template).toBe("debtnext");
    expect(settings.lockup).toBe("tsi");
    expect(settings.fields.signer_name).toBe("Paul Goske");
  });

  it("refuses before Plan & assign is done", () => {
    const { db, rfp_id } = seed({ state: "planning" });
    expect(saveProposalSettings(db, { rfp_id, actor_id: "nikki", choices: {} }).ok).toBe(false);
  });

  it("goes to a super admin before Plan & assign is done, marked as a draft on every page (D-225)", async () => {
    expect(proposalTakeable("planning", "writer")).toBe(false);
    expect(proposalTakeable("planning", "super_admin")).toBe(true);
    expect(proposalTakeable("drafting", "writer")).toBe(true);
    const { db, rfp_id } = seed({ state: "planning" });
    const built = await buildProposal(db, rfp_id);
    expect(built).toMatchObject({ draft: true, questions: 3, answered: 2, file_name: "Saskatchewan Government Insurance - RFP 26-26 - proposal DRAFT.docx" });
    const { zip, xml } = await docOf(built.buffer);
    expect(xml).toContain(EARLY_DRAFT_NOTE.replace("&", "&amp;"));
    const headers = await Promise.all(Object.keys(zip.files).filter((n) => /^word\/header\d+\.xml$/.test(n)).map((n) => zip.file(n)!.async("string")));
    expect(headers.some((h) => h.includes("DRAFT · Saskatchewan Government Insurance"))).toBe(true);
    // The question with no answer yet is an empty box, still tagged so an edit can come back.
    const { items } = await readTaggedDocx(built.buffer);
    expect(items).toHaveLength(3);
    // Taking it is recorded, once per distinct file, and changes nothing else.
    recordProposalDownload(db, rfp_id, "connor.laughlin", built);
    recordProposalDownload(db, rfp_id, "connor.laughlin", built);
    const events = db.select().from(S.workflow_events).where(eq(S.workflow_events.rfp_id, rfp_id)).all();
    expect(events.map((e) => [e.event_type, e.actor_id, (e.metadata as { draft?: boolean }).draft])).toEqual([["proposal.downloaded", "connor.laughlin", true]]);
    expect(db.select().from(S.rfp_opportunities).where(eq(S.rfp_opportunities.rfp_id, rfp_id)).get()?.lifecycle_state).toBe("planning");
    // Once open, the same RFP's file is the plain proposal again.
    db.update(S.rfp_opportunities).set({ lifecycle_state: "drafting" as never }).where(eq(S.rfp_opportunities.rfp_id, rfp_id)).run();
    const open = await buildProposal(db, rfp_id);
    expect(open.draft).toBe(false);
    expect((await docOf(open.buffer)).xml).not.toContain("DRAFT.");
  });
});

describe("the executive summary on every proposal (D-265)", () => {
  it("leaves the template's Proposal response heading out, so the RFP's first section opens the response on a page of its own", async () => {
    for (const id of TEMPLATE_IDS) {
      const { xml } = await docOf((await fillProposal(fs.readFileSync(templatePath(id)), input(id))).buffer);
      expect(xml).not.toMatch(/>Proposal response</i);
      expect(xml).toContain("Company background");
      // The template's own guidance for the response goes with it.
      expect(xml).not.toContain("[Section name]");
    }
    // A response that opens with a question, not a heading, still starts a page.
    const { xml } = await docOf((await fillProposal(fs.readFileSync(templatePath("tsi")), input("tsi", { body: input("tsi").body.slice(1) }))).buffer);
    const at = xml.indexOf("Describe your history.");
    expect(xml.slice(xml.lastIndexOf("<w:p>", at), at)).toMatch(/<w:pStyle w:val="[^"]+"\/><w:pageBreakBefore\/>/);
  });

  it("drops the summary page, proof points and all, when a person says no, and keeps it by default", async () => {
    for (const id of TEMPLATE_IDS) {
      const kept = (await docOf((await fillProposal(fs.readFileSync(templatePath(id)), input(id))).buffer)).xml;
      expect(kept).toMatch(/>Executive summary</);
      expect(kept).toContain("PROOF AT A GLANCE");
      const { buffer, unfilled } = await fillProposal(fs.readFileSync(templatePath(id)), input(id, { fields: { ...full, lead: "", summary: "" }, no_summary: true }));
      const { xml } = await docOf(buffer);
      expect(xml).not.toMatch(/>Executive summary</);
      expect(xml).not.toContain("PROOF AT A GLANCE");
      // Nothing of the summary is left to fill.
      expect(unfilled.filter((u) => /replace this section|one or two sentences/i.test(u))).toEqual([]);
      expect(xml).toContain("Company background");
    }
  });

  it("reads a page limit the RFP's words give the summary, and nothing else", () => {
    expect(summaryPagesIn("Executive Summary (not to exceed two (2) pages)")).toBe(2);
    expect(summaryPagesIn("Provide a one-page executive summary of your approach.")).toBe(1);
    expect(summaryPagesIn("The Executive Summary shall be limited to 3 pages.")).toBe(3);
    expect(summaryPagesIn("Proposals may not exceed 40 pages.")).toBeNull();
    expect(summaryPagesIn("Include an executive summary.")).toBeNull();
  });

  it("suggests the summary question's limit, else an instruction's, until a person says it; saying it is kept at any stage", () => {
    const db = openDb(":memory:");
    const rfp_id = db.insert(S.rfp_opportunities).values({ rfp_name: "Collections", issuer_name: "Acme", line_of_business: "ARM", lifecycle_state: "triage" as never }).returning().get().rfp_id;
    const row = (ordinal: number, values: Partial<typeof S.requirements.$inferInsert>) => db.insert(S.requirements).values({ rfp_id, ordinal, requirement_text: "", normalized_requirement: "", category: "general", ...values }).returning().get().requirement_id;
    expect(summaryRead(db, rfp_id)).toBeNull();
    const instruction = row(1, { kind: "instruction", requirement_text: "The Executive Summary must not exceed two pages.", source_label: "2.4" });
    expect(summaryRead(db, rfp_id)).toEqual({ pages: 2, requirement_id: instruction, label: "2.4" });
    const question = row(2, { kind: "question", requirement_text: "Provide an executive summary.", source_label: "3.1", page_limit: 1 });
    expect(summaryRead(db, rfp_id)).toMatchObject({ pages: 1, requirement_id: question });
    // Until a person says it: on, with the limit read, and nobody named.
    const settings = proposalSettings(db, rfp_id).settings;
    expect(settings.summary).toBeUndefined();
    expect(summaryOf(settings, summaryRead(db, rfp_id))).toEqual({ on: true, pages: 1 });
    expect(summarySaidBy(db, rfp_id)).toBeNull();
    // Said at triage, before the proposal opens.
    expect(saveSummaryChoice(db, { rfp_id, actor_id: "nikki.parker", summary: { on: true, pages: 2 } })).toEqual({ ok: true, message: "Saved." });
    expect(proposalSettings(db, rfp_id).settings.summary).toEqual({ on: true, pages: 2 });
    expect(summarySaidBy(db, rfp_id)?.actor_id).toBe("nikki.parker");
    // The proposal's other details stay closed until Plan & assign is done.
    expect(saveProposalSettings(db, { rfp_id, actor_id: "nikki.parker", choices: { fields: { response_title: "x" } } }).ok).toBe(false);
    // A later save of the other details keeps the person's word, and doesn't name a new one for it.
    db.update(S.rfp_opportunities).set({ lifecycle_state: "drafting" as never }).where(eq(S.rfp_opportunities.rfp_id, rfp_id)).run();
    const now = proposalSettings(db, rfp_id).settings;
    saveProposalSettings(db, { rfp_id, actor_id: "joanna.neal", choices: { ...now, fields: { ...now.fields, response_title: "Recovery for Acme" } } });
    expect(proposalSettings(db, rfp_id).settings.summary).toEqual({ on: true, pages: 2 });
    expect(summarySaidBy(db, rfp_id)?.actor_id).toBe("nikki.parker");
    // Typing the summary's own words doesn't say whether there is one.
    const was = proposalSettings(db, rfp_id).settings;
    saveProposalSettings(db, { rfp_id, actor_id: "neil.carter", choices: { ...was, fields: { ...was.fields, summary: "We recover more." } } });
    expect(summarySaidBy(db, rfp_id)?.actor_id).toBe("nikki.parker");
    // Confirming the suggestion as it stands is kept: that is what confirms it.
    saveProposalSettings(db, { rfp_id, actor_id: "joanna.neal", choices: { ...proposalSettings(db, rfp_id).settings, summary: { on: false, pages: null } } });
    expect(proposalSettings(db, rfp_id).settings.summary).toEqual({ on: false, pages: null });
    expect(summarySaidBy(db, rfp_id)?.actor_id).toBe("joanna.neal");
    expect(cleanChoices({ summary: { on: "yes", pages: 2 } }).summary).toBeUndefined();
    expect(cleanChoices({ summary: { on: true, pages: 500 } }).summary).toEqual({ on: true, pages: null });
  });

  it("builds the file without the summary page once a person said no", async () => {
    const db = openDb(":memory:");
    const rfp_id = db.insert(S.rfp_opportunities).values({ rfp_name: "Collections", issuer_name: "Acme", line_of_business: "ARM", lifecycle_state: "drafting" as never }).returning().get().rfp_id;
    db.insert(S.requirements).values({ rfp_id, ordinal: 1, requirement_text: "Describe your history.", normalized_requirement: "", category: "general", kind: "question", source_label: "3.1" }).run();
    expect((await docOf((await buildProposal(db, rfp_id)).buffer)).xml).toMatch(/>Executive summary</);
    saveSummaryChoice(db, { rfp_id, actor_id: "nikki.parker", summary: { on: false, pages: null } });
    const built = await buildProposal(db, rfp_id);
    expect((await docOf(built.buffer)).xml).not.toMatch(/>Executive summary</);
    expect(built.unfilled.filter((u) => /replace this section/i.test(u))).toEqual([]);
  });
});
