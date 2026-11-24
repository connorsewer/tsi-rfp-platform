import { clearFixturePeople } from "@/test/people";
import fs from "node:fs";
import { setRestricted } from "@/lib/library/restricted";
import os from "node:os";
import path from "node:path";
import { Document, ImageRun, Packer, Paragraph, Table, TableCell, TableRow } from "docx";
import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { openDb } from "@/lib/domain/db";
import { content_items, facts_registry, verification_ledger, workflow_events } from "@/lib/domain/schema";
import { deleteFact, undoFactDelete } from "@/lib/facts/delete";
import { promoteContentItem } from "@/lib/domain/trust";
import { demoteUnledgeredTrust } from "./trust";
import { cellLine, parseLibraryDocXml, readNumbering } from "./import/library-doc";
import { attachedFilesOf, statusOf } from "./import/responsive-docs";
import { mapHeader, toRecord, type ResponsiveRecord } from "./import/responsive";
import { demoOverlayRows, fixtureRegistryRows, parseFactsRegistry, readFactsRegistry } from "./import/facts-registry";
import { importAll, kbContentType, kbTrustStatus, lobTagsFor } from "./import";
import { effectiveFacts } from "@/lib/governance/numbers";

const p = (style: string | null, text: string, drawing = false) =>
  `<w:p>${style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ""}` +
  `<w:r>${drawing ? "<w:drawing/>" : ""}<w:t>${text}</w:t></w:r></w:p>`;

const metaTable = (rows: Array<[string, string]>) =>
  `<w:tbl>${rows
    .map(([k, v]) => `<w:tr><w:tc>${p(null, k)}</w:tc><w:tc>${p(null, v)}</w:tc></w:tr>`)
    .join("")}</w:tbl>`;

function entry(id: string, question: string, body: string[], extra: string = "") {
  return (
    p("Question", question) +
    metaTable([
      ["Question Id", id],
      ["Tags", "multi-factor authentication;security"],
      ["Collections", "Information Security"],
      ["Used Count", "12"],
      ["Last Used Date", "2026-05-01"],
      ["Star Rating", "4"],
      ["Status", "ACTIVE"],
      ["Next Review Date", "2027-01-01"],
      ["Last Reviewed Date", "2026-01-01"],
    ]) +
    p(null, "") +
    p("AnswerHeader", "Response") +
    body.map((line) => p(null, line)).join("") +
    extra
  );
}

const SYNTHETIC_DOC =
  `<?xml version="1.0"?><w:document xmlns:w="x"><w:body>` +
  p("Title", "TSI Answer Library") +
  p("AnswerHeader", "") + // the orphan in the cover block
  entry("aaa111", "What is your company address?", ["500 Virginia Drive", "Fort Washington, PA"]) +
  entry("bbb222", "Do you enforce multi-factor authentication?", ["Yes. TSI uses Entrust Identity Guard."]) +
  entry("ccc333", "Describe your collection workflow.", ["COLLECTION APPROACH"], p(null, "", true) +
    `<w:tbl><w:tr><w:tc>${p(null, "Stage")}</w:tc><w:tc>${p(null, "Day")}</w:tc></w:tr>` +
    `<w:tr><w:tc>${p(null, "Letter 1")}</w:tc><w:tc>${p(null, "0")}</w:tc></w:tr></w:tbl>`) +
  `</w:body></w:document>`;

describe("library-doc parser", () => {
  it("yields one record per Question paragraph and skips the orphan AnswerHeader", async () => {
    const records = [];
    for await (const r of parseLibraryDocXml(SYNTHETIC_DOC)) records.push(r);

    expect(records.map((r) => r.question_id)).toEqual(["aaa111", "bbb222", "ccc333"]);
    expect(records[0].question).toBe("What is your company address?");
    expect(records[0].answer).toBe("500 Virginia Drive\nFort Washington, PA");
    expect(records[0].answer).not.toContain("Response");
    expect(records[1].metadata["Used Count"]).toBe("12");
    expect(records[1].metadata["Collections"]).toBe("Information Security");
    expect(Object.keys(records[1].metadata)).toHaveLength(9);
    // In-answer tables and image anchors survive as text.
    expect(records[2].answer).toContain("[image]");
    expect(records[2].answer).toContain("Letter 1 | 0");
  });
});

describe("library-doc parser, full Responsive export (D-039)", () => {
  it("reads the TSI question style, keeps bullets, and treats a question-styled line inside an answer as answer text", async () => {
    const q = (id: string, question: string) => p("TSIQuestionwithoutNumber", question) + metaTable([["Question Id", id], ["Used Count", "0"], ["Status", "ACTIVE"]]) + p("AnswerHeader", "Response");
    const xml =
      `<?xml version="1.0"?><w:document xmlns:w="x"><w:body>` +
      q("ddd444", "Describe your onboarding.") +
      p(null, "Onboarding has three steps:") +
      p("ListBullet", "Kickoff") +
      p("ListBullet2", "Data mapping") +
      p("TSIQuestionwithoutNumber", "What happens after go-live?") + // a sub-heading, no metadata table follows
      p(null, "Weekly reviews for 90 days.") +
      q("eee555", "Do you use subcontractors?") +
      p(null, "No.") +
      `</w:body></w:document>`;
    const records = [];
    for await (const r of parseLibraryDocXml(xml)) records.push(r);
    expect(records.map((r) => r.question_id)).toEqual(["ddd444", "eee555"]);
    expect(records[0].answer).toBe("Onboarding has three steps:\n• Kickoff\n  • Data mapping\nWhat happens after go-live?\nWeekly reviews for 90 days.");
    expect(records[1].answer).toBe("No.");
  });
});

describe("library-doc parser, layout the review found lost (D-055)", () => {
  const NUMBERING =
    `<w:numbering>` +
    `<w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:pStyle w:val="TSIBodyTextNumberedHeader"/><w:lvlText w:val="%1."/></w:lvl>` +
    `<w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="lowerLetter"/><w:lvlText w:val="%2)"/></w:lvl></w:abstractNum>` +
    `<w:abstractNum w:abstractNumId="7"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="\uf0b7"/></w:lvl></w:abstractNum>` +
    `<w:num w:numId="6"><w:abstractNumId w:val="1"/></w:num><w:num w:numId="12"><w:abstractNumId w:val="7"/></w:num>` +
    `</w:numbering>`;
  const STYLES = `<w:styles><w:style w:type="paragraph" w:styleId="TSIBodyTextNumberedHeader"><w:pPr><w:numPr><w:numId w:val="6"/></w:numPr></w:pPr></w:style></w:styles>`;
  const listP = (numId: string, ilvl: number, text: string) => `<w:p><w:pPr><w:numPr><w:ilvl w:val="${ilvl}"/><w:numId w:val="${numId}"/></w:numPr></w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
  const q = (id: string, question: string) =>
    p("TSIQuestionwithoutNumber", question) + metaTable([["Question Id", id], ["Current Process State (Cannot update)", "ARCHIVED"]]) + p("AnswerHeader", "Response");
  const cell = (...paras: string[]) => `<w:tc>${paras.join("")}</w:tc>`;

  it("numbers lists from the file's definitions, restarts them at each entry, and keeps bullets inside cells", async () => {
    const xml =
      `<?xml version="1.0"?><w:document xmlns:w="x"><w:body>` +
      q("n1", "Describe your payment controls.") +
      p("TSIBodyTextNumberedHeader", "Scan line check") +
      listP("6", 1, "Check digit") +
      listP("6", 1, "Rekey on mismatch") +
      p(null, "Body text between items.") +
      p("TSIBodyTextNumberedHeader", "Amount check") +
      listP("12", 0, "A bullet set on the paragraph") +
      `<w:tbl><w:tr>${cell(p(null, "Coverage"))}${cell(listP("12", 0, "Auto"), listP("12", 0, "Umbrella"))}</w:tr></w:tbl>` +
      q("n2", "Describe your lockbox.") +
      p("TSIBodyTextNumberedHeader", "Pickup") +
      `</w:body></w:document>`;
    const records = [];
    for await (const r of parseLibraryDocXml(xml, readNumbering(NUMBERING, STYLES))) records.push(r);
    expect(records[0].answer).toBe(
      "1. Scan line check\n  a) Check digit\n  b) Rekey on mismatch\nBody text between items.\n2. Amount check\n• A bullet set on the paragraph\nCoverage | • Auto • Umbrella",
    );
    expect(records[1].answer).toBe("1. Pickup");
    expect(statusOf(records[0].metadata)).toBe("ARCHIVED");
  });

  it("keeps a table row on one line, holds merged columns under their headers, and reads nested tables, check marks and ligatures", async () => {
    const span = (n: number, text: string) => `<w:tc><w:tcPr><w:gridSpan w:val="${n}"/></w:tcPr>${p(null, text)}</w:tc>`;
    const wing = (c: string) => `<w:p><w:r><w:rPr><w:rFonts w:ascii="Wingdings" w:hAnsi="Wingdings"/></w:rPr><w:t>${c}</w:t></w:r></w:p>`;
    const xml =
      `<?xml version="1.0"?><w:document xmlns:w="x"><w:body>` +
      q("t1", "What insurance do you carry?") +
      `<w:tbl><w:tr>${cell(p(null, "Type"))}${span(2, "Limits")}</w:tr>` +
      `<w:tr>${cell(p(null, "General Liability"))}${cell(p(null, "Each Occurrence"), p(null, "General Aggregate"))}${cell(p(null, "$1,000,000"), p(null, "$2,000,000"))}</w:tr>` +
      `<w:tr>${cell(p(null, "Cyber"), `<w:tbl><w:tr>${cell(p(null, "Relevant Clients"))}</w:tr></w:tbl>`)}${cell(wing("\u00fc"))}${cell(p(null, "\ufb01rst\u200b line"))}</w:tr></w:tbl>` +
      `</w:body></w:document>`;
    const records = [];
    for await (const r of parseLibraryDocXml(xml)) records.push(r);
    expect(records[0].answer).toBe(
      "Type | Limits | \nGeneral Liability | Each Occurrence; General Aggregate | $1,000,000; $2,000,000\nCyber; Relevant Clients | ✓ | first line",
    );
  });

  it("joins a cell's paragraphs so the row reads alone", () => {
    expect(cellLine(["Each Occurrence", "Aggregate"])).toBe("Each Occurrence; Aggregate");
    expect(cellLine(["Coverage:", "• Auto", "• Umbrella"])).toBe("Coverage: • Auto • Umbrella");
    expect(cellLine(["Line one\nline two", ""])).toBe("Line one; line two");
  });

  it("reads the export's attachment list", () => {
    expect(attachedFilesOf({ "Attached Files": "TSI COI 2025.pdf;\nW-9.pdf" })).toEqual(["TSI COI 2025.pdf", "W-9.pdf"]);
    expect(statusOf({ Status: "active" })).toBe("ACTIVE");
    expect(statusOf({})).toBe("");
  });
});

describe("responsive reader", () => {
  it("maps identically whatever order the columns are in", () => {
    // exceljs row.values is 1-based, so index 0 is a hole.
    const orderA = [undefined, "ID", "Question", "Alternate Questions", "Answer_Response", "Tags", "Used Count (Cannot update)", "Last Used Date", "Created Date"];
    const orderB = [undefined, "ID", "Question", "Alternate Questions", "Answer_Response", "Created Date", "Last Used Date", "Tags", "Used Count (Cannot update)"];
    const cellsA = [undefined, "id-1", "Q?", "alt", "A.", "tag1;tag2", "7", "2026-05-01", "2023-08-22"];
    const cellsB = [undefined, "id-1", "Q?", "alt", "A.", "2023-08-22", "2026-05-01", "tag1;tag2", "7"];

    const a = toRecord(mapHeader(orderA), (i) => cellsA[i] ?? "");
    const b = toRecord(mapHeader(orderB), (i) => cellsB[i] ?? "");

    const expected: ResponsiveRecord = {
      id: "id-1",
      question: "Q?",
      alternate_questions: "alt",
      answer: "A.",
      tags: "tag1;tag2",
      used_count: 7,
      last_used_date: "2026-05-01",
      created_date: "2023-08-22",
    };
    expect(a).toEqual(expected);
    expect(b).toEqual(expected);
  });
});

const REGISTRY_MD = `# Canonical facts

| Fact | Value | Scope | Proof status | Verifier | Notes |
|---|---|---|---|---|---|
| Managed receivables | $60B+ | Cross-LOB | verified | Michael Orefice | Resolved. |
| Company headcount | 4,900 | Corporate | verified | — | Total employees. |
| PULSE denial overturn | 86% | Healthcare RCM | verified | Angela Armstrong | Validated. |
| Operational scale | 20+ sites, 10,000+ agents | Cross-LOB | verified | — | Capacity. |
| Certifications | SOC 2 Type II, HITRUST | Cross-LOB | external-safe | Andrew Budish | Confirm scope. |
`;

describe("facts-registry parser", () => {
  const rows = parseFactsRegistry(REGISTRY_MD);
  const byId = new Map(rows.map((r) => [r.fact_id, r]));

  it("derives value_number and unit", () => {
    expect(byId.get("managed-receivables")).toMatchObject({ value_number: 60e9, unit: "USD" });
    expect(byId.get("company-headcount")).toMatchObject({ value_number: 4900, unit: null });
    expect(byId.get("pulse-denial-overturn")).toMatchObject({ value_number: 86, unit: "%" });
    // Non-numeric rows keep value_number null.
    expect(byId.get("certifications")).toMatchObject({ value_number: null, governance: "external-safe" });
  });

  it("splits a two-number row into two rows", () => {
    expect(byId.get("operational-scale-sites")).toMatchObject({ value_number: 20, unit: "sites" });
    expect(byId.get("operational-scale-agents")).toMatchObject({ value_number: 10000, unit: "agents" });
    expect(byId.has("operational-scale")).toBe(false);
  });

  it("keeps registry rows as source=registry and adds the demo overlay", () => {
    expect(rows.every((r) => r.source === "registry")).toBe(true);
    const overlay = demoOverlayRows();
    expect(overlay.map((r) => r.label)).toEqual(["Company headcount", "Certifications"]);
    expect(overlay.every((r) => r.source === "demo_overlay" && r.governance === "approved")).toBe(true);
    expect(overlay[0]).toMatchObject({ value_text: "10,000+", value_number: 10000 });
    expect(overlay[1].value_text).toContain("ISO 27001 aligned (not certified)");
    expect(overlay[1].value_text).not.toMatch(/HITRUST/);
  });
});

describe("trust status mapping", () => {
  it("maps KB governance and proof status, and never to approved_trusted", () => {
    expect(kbTrustStatus("external-safe", "verified")).toBe("review_needed");
    expect(kbTrustStatus("needs-verification", "directional")).toBe("review_needed");
    expect(kbTrustStatus("internal-only", "directional")).toBe("reference_only");
    expect(kbTrustStatus("external-safe", "directional")).toBe("imported_unreviewed");
    for (const governance of ["external-safe", "needs-verification", "internal-only", "external-approved", "gated-COI", ""]) {
      for (const proof of ["verified", "directional", "placeholder", ""]) {
        expect(kbTrustStatus(governance, proof)).not.toBe("approved_trusted");
      }
    }
  });

  it("maps article_type to a content type", () => {
    expect(kbContentType("proof")).toBe("fact");
    expect(kbContentType("regulatory")).toBe("policy_or_control");
    expect(kbContentType("overview")).toBe("narrative");
  });

  it("maps collections to lines of business", () => {
    expect(lobTagsFor("TSI Canada", "")).toEqual(["TSI_CANADA"]);
    expect(lobTagsFor("VetVantage", "")).toEqual(["VETVANTAGE"]);
    expect(lobTagsFor("Something New", "")).toEqual(["OTHER"]);
    expect(lobTagsFor("TSI Canada\nInformation Security", "").sort()).toEqual(["OTHER", "TSI_CANADA"]);
  });
});

async function fixtures(dir: string, address = "500 Virginia Drive", nextReview = "2027-01-01") {
  const responsive = path.join(dir, "responsive.xlsx");
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("Answer Library");
  sheet.addRow(["ID", "Question", "Alternate Questions", "Answer_Response", "Created Date", "Last Used Date", "Tags", "Used Count (Cannot update)"]);
  sheet.addRow(["aaa111", "What is your company address?", "", address, "2023-08-22", "2026-07-13", "headquarters", 295]);
  sheet.addRow(["bbb222", "Do you enforce multi-factor authentication?", "", "", "2023-08-22", "2026-05-01", "mfa;security", 8]);
  await workbook.xlsx.writeFile(responsive);

  const sme = path.join(dir, "sme.xlsx");
  const smeBook = new ExcelJS.Workbook();
  const smeSheet = smeBook.addWorksheet("Sheet1");
  smeSheet.addRow(["TSI RFP SME/Contributor List"]);
  smeSheet.addRow(["Name", "Title ", "Department", "Phone", "Email", "RFP Responsibility"]);
  smeSheet.addRow(["Gabe Barrett", "Director", "InfoSec", "", "gabe@example.com", "Oversight of data security technical questions"]);
  smeSheet.addRow(["Jessica Bachman", "Counsel", "Legal", "", "jess@example.com", "Legal review of RFP Terms and Conditions"]);
  await smeBook.xlsx.writeFile(sme);

  const wiki = path.join(dir, "wiki");
  fs.mkdirSync(path.join(wiki, "09-security"), { recursive: true });
  fs.writeFileSync(
    path.join(wiki, "09-security", "09-1-controls.md"),
    `---\narticle_id: "09-security-controls-001"\ntitle: "Security controls"\ndomain: "09-security"\nlob: "Cross-LOB"\narticle_type: "regulatory"\ngovernance: "external-safe"\nproof_status: "verified"\nkeywords: ["security", "encryption"]\n---\n\n# Security controls\n\nNIST-aligned controls.\n`,
  );
  fs.writeFileSync(path.join(wiki, "index.md"), `# Index\n\nNo front matter, so not an article.\n`);

  const registry = path.join(dir, "registry.md");
  fs.writeFileSync(registry, REGISTRY_MD);

  const libraryDoc = path.join(dir, "library.docx");
  const doc = new Document({
    styles: { paragraphStyles: [{ id: "Question", name: "Question" }, { id: "AnswerHeader", name: "AnswerHeader" }] },
    sections: [
      {
        children: [
          new Paragraph({ text: "Do you enforce multi-factor authentication?", style: "Question" }),
          new Table({
            rows: ([
              ["Question Id", "bbb222"],
              ["Collections", "Information Security"],
              ["Tags", "mfa;security"],
              ["Used Count", "8"],
              ["Star Rating", "4"],
              ["Status", "ACTIVE"],
              ["Last Used Date", "2026-05-01"],
              ["Next Review Date", nextReview],
              ["Last Reviewed Date", "2026-01-01"],
            ] as Array<[string, string]>).map(
              ([k, v]) => new TableRow({ children: [new TableCell({ children: [new Paragraph(k)] }), new TableCell({ children: [new Paragraph(v)] })] }),
            ),
          }),
          new Paragraph({ text: "Response", style: "AnswerHeader" }),
          new Paragraph("Yes. TSI uses Entrust Identity Guard for two-factor authentication."),
        ],
      },
    ],
  });
  fs.writeFileSync(libraryDoc, await Packer.toBuffer(doc));

  return { responsive: [responsive], smeList: sme, kbWiki: wiki, factsRegistry: registry, libraryDoc };
}

describe("importAll", () => {
  it("imports an entry whose Next Review Date names no real day, with no recheck date, instead of stopping (primitive obsession PR 3)", { timeout: 30_000 }, async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "retrieve-import-"));
    try {
      const db = openDb(":memory:");
      clearFixturePeople(db);
      await importAll(db, await fixtures(dir, "500 Virginia Drive", "2025-02-30"));
      const mfa = db.select().from(content_items).all().find((r) => r.origin_ref === "bbb222");
      expect(mfa).toBeDefined();
      expect(mfa?.next_review_due_at).toBeNull();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("imports every source, keeps imported rows unreviewed, and is idempotent", { timeout: 30_000 }, async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "retrieve-import-"));
    try {
      const db = openDb(":memory:");
      clearFixturePeople(db);
      const counts = await importAll(db, await fixtures(dir));

      expect(counts.responsive_rows).toBe(2);
      expect(counts.responsive_empty_answers).toBe(1);
      expect(counts.kb_articles).toBe(1);
      expect(counts.people).toBe(2);
      expect(counts.facts_rows).toBe(8); // 5 table rows, one splits in two, + 2 overlay

      const rows = db.select().from(content_items).all();
      const responsiveRows = rows.filter((r) => r.origin === "responsive_export");
      expect(responsiveRows).toHaveLength(2);
      // BR-012: nothing imported is trusted.
      expect(responsiveRows.every((r) => r.trust_status === "imported_unreviewed")).toBe(true);
      expect(rows.some((r) => r.trust_status === "approved_trusted")).toBe(false);
      expect(rows.find((r) => r.origin === "kb_wiki")?.trust_status).toBe("review_needed");

      // The library entry enriched the Responsive row rather than adding one.
      expect(counts.library_entries).toBe(1);
      expect(counts.library_only).toBe(0);
      const mfa = responsiveRows.find((r) => r.origin_ref === "bbb222")!;
      expect(mfa.line_of_business_tags).toContain("OTHER");
      expect(mfa.domain_tags).toContain("information_security");
      expect(mfa.metadata.star_rating).toBe("4");
      // The Responsive answer was empty, so the library answer won.
      expect(mfa.content_text_or_reference).toContain("Entrust Identity Guard");
      expect(counts.library_answer_wins).toBe(1);

      // Rerun: same row count, no duplicates.
      const again = await importAll(db, await fixtures(dir));
      expect(again.by_origin).toEqual(counts.by_origin);
      expect(db.select().from(content_items).all()).toHaveLength(rows.length);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

const PNG_1PX = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

/** A Responsive Word export file (Neil's "Set 1/Set 2" layout): TSI question style, metadata table, answer. */
async function exportDoc(
  file: string,
  entries: Array<{ id: string; question: string; answer: string; used?: string; status?: string; tags?: string; alert?: string; lastUsed?: string; image?: Buffer }>,
) {
  const doc = new Document({
    styles: { paragraphStyles: [{ id: "TSIQuestionwithoutNumber", name: "TSIQuestionwithoutNumber" }, { id: "AnswerHeader", name: "AnswerHeader" }] },
    sections: [
      {
        children: entries.flatMap((e) => [
          new Paragraph({ text: e.question, style: "TSIQuestionwithoutNumber" }),
          new Table({
            rows: ([
              ["Question Id", e.id],
              ["Collections", "Information Security"],
              ["Tags", e.tags ?? "security"],
              ["Used Count", e.used ?? "0"],
              ["Status", e.status ?? "ACTIVE"],
              ["Created Date", "2026-02-10T14:00:00Z"],
              ["Last Used Date", e.lastUsed ?? (e.used && e.used !== "0" ? "2026-08-01" : "")],
              ["Alert Text", e.alert ?? ""],
            ] as Array<[string, string]>).map(
              ([k, v]) => new TableRow({ children: [new TableCell({ children: [new Paragraph(k)] }), new TableCell({ children: [new Paragraph(v)] })] }),
            ),
          }),
          new Paragraph({ text: "Response", style: "AnswerHeader" }),
          new Paragraph(e.answer),
          ...(e.image ? [new Paragraph({ children: [new ImageRun({ type: "png", data: e.image, transformation: { width: 10, height: 10 } })] })] : []),
        ]),
      },
    ],
  });
  fs.writeFileSync(file, await Packer.toBuffer(doc));
}

describe("importAll with the full Responsive Word export (D-039)", () => {
  it("uses the export as the spine, keeps older references out of drafting, archives what the export dropped, and marks heavy use", { timeout: 30_000 }, async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "retrieve-export-"));
    try {
      const src = await fixtures(dir);
      // The 3x doc also lists an answer the export no longer has.
      const library3x = path.join(dir, "used-3x.docx");
      await exportDoc(library3x, [
        { id: "bbb222", question: "Do you enforce multi-factor authentication?", answer: "Older wording of the MFA answer.", used: "9" },
        { id: "zzz999", question: "Describe your fax policy.", answer: "TSI accepts faxes at headquarters.", used: "4" },
      ]);
      const exportDir = path.join(dir, "export");
      fs.mkdirSync(exportDir);
      await exportDoc(path.join(exportDir, "Set 1 - 1 of 1.docx"), [
        { id: "bbb222", question: "Do you enforce multi-factor authentication?", answer: "Yes. TSI requires phishing-resistant MFA for every workforce login.", used: "31" },
        { id: "aaa111", question: "Healthcare - What is your company address?", answer: "500 Virginia Drive, Fort Washington, PA", used: "295" },
      ]);
      await exportDoc(path.join(exportDir, "Set 2 - 1 of 1.docx"), [{ id: "fff666", question: "Do you run tabletop exercises?", answer: "Yes, twice a year with the incident response team.", used: "0" }]);
      await exportDoc(path.join(exportDir, "Set 2 - Older Reference content.docx"), [{ id: "ref777", question: "Client reference - Acme Health", answer: "Acme Health, contact on request.", used: "0" }]);

      const db = openDb(":memory:");
      const counts = await importAll(db, { ...src, libraryDoc: library3x, responsiveDocs: [exportDir, path.join(dir, "missing-folder")], kbWiki: path.join(dir, "no-wiki"), skipMissing: true });

      // The export is the spine; the .xlsx files were skipped.
      expect(counts.responsive_docs).toMatchObject({ files: 3, entries: 4, repeated: 0, never_used: 2, older_reference: 1 });
      expect(counts.kb_articles).toBe(0); // missing, skipped rather than failing
      const byRef = new Map(db.select().from(content_items).all().map((r) => [r.origin_ref, r]));
      const mfa = byRef.get("bbb222")!;
      expect(mfa.content_text_or_reference).toContain("phishing-resistant"); // the export's newer text
      expect(mfa.usage_count).toBe(31);
      expect(mfa.metadata.heavy_use).toEqual({ since: "2025-07-01", min_uses: 3 });
      expect(mfa.metadata.export_file).toBe("Set 1 - 1 of 1.docx");
      expect(byRef.get("fff666")!.metadata.heavy_use).toBeUndefined();
      // The title prefix counts toward the line of business, and moves off the title (D-045).
      expect(byRef.get("aaa111")!.line_of_business_tags).toContain("HCRCM");
      expect(byRef.get("aaa111")!.title).toBe("What is your company address?");
      expect(byRef.get("aaa111")!.metadata.labels).toEqual({ market: "Healthcare" });
      expect(byRef.get("aaa111")!.metadata.alternate_questions).toBe("Healthcare - What is your company address?");
      expect(byRef.get("aaa111")!.content_text_or_reference).toBe("500 Virginia Drive, Fort Washington, PA");
      expect(byRef.get("ref777")!.trust_status).toBe("stale");
      // D-141: an older client reference starts restricted; a plain answer doesn't.
      expect(byRef.get("ref777")!.metadata.restricted).toMatchObject({ reasons: ["client_contacts"], by: "retrieve.import" });
      expect(byRef.get("aaa111")!.metadata.restricted).toBeUndefined();
      // Only in the 3x doc: deleted or replaced in Responsive.
      expect(byRef.get("zzz999")!.trust_status).toBe("archived");
      expect(byRef.get("zzz999")!.metadata.not_in_export).toBeTruthy();
      expect(counts.not_in_export).toEqual({ archived: 1, flagged: 0, restored: 0, refused: null });

      // A reviewed answer the export drops is flagged, never archived. Rerun is stable.
      db.update(content_items).set({ trust_status: "review_needed" }).where(eq(content_items.origin_ref, "zzz999")).run();
      // A person's restricted mark, and a lifted one, outlast a re-import (D-141).
      setRestricted(db, { content_item_id: byRef.get("aaa111")!.content_item_id, restricted: true, reasons: ["registration_ids"], actor_id: "nikki.parker" });
      setRestricted(db, { content_item_id: byRef.get("ref777")!.content_item_id, restricted: false, actor_id: "nikki.parker" });
      const again = await importAll(db, { ...src, libraryDoc: library3x, responsiveDocs: [exportDir], kbWiki: path.join(dir, "no-wiki"), skipMissing: true });
      expect(again.by_origin).toEqual(counts.by_origin);
      expect(db.select().from(content_items).where(eq(content_items.origin_ref, "aaa111")).get()!.metadata.restricted).toMatchObject({ reasons: ["registration_ids"], by: "nikki.parker" });
      expect(db.select().from(content_items).where(eq(content_items.origin_ref, "ref777")).get()!.metadata.restricted).toBeUndefined();
      expect(db.select().from(content_items).where(eq(content_items.origin_ref, "zzz999")).get()!.trust_status).toBe("review_needed");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("tidies each entry on the way in and keeps what a person set in the app on re-import (D-045)", { timeout: 30_000 }, async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "retrieve-tidy-"));
    try {
      const exportDir = path.join(dir, "export");
      fs.mkdirSync(exportDir);
      await exportDoc(path.join(exportDir, "Set 1 - 1 of 1.docx"), [
        {
          id: "ccc333",
          question: "DebtNext - How  often do you audit [Client Name]'s  accounts?",
          answer: "Quarterly for [CLIENTNAME], with XXX auditors on staff.",
          used: "4",
          tags: "audits\nSource: CarMax",
          alert: "Specific for Current Client Only",
          image: PNG_1PX,
        },
      ]);
      const db = openDb(":memory:");
      const store = path.join(dir, "library");
      const opts = {
        responsive: [],
        responsiveDocs: [exportDir],
        libraryDoc: path.join(dir, "none.docx"),
        kbWiki: path.join(dir, "none"),
        factsRegistry: path.join(dir, "none.md"),
        smeList: path.join(dir, "none.xlsx"),
        skipMissing: true,
        libraryFileDir: store,
      };
      await importAll(db, opts);
      const row = () => db.select().from(content_items).where(eq(content_items.origin_ref, "ccc333")).get()!;
      const r = row();
      expect(r.title).toBe("How often do you audit [ClientName]'s accounts?");
      expect(r.content_text_or_reference).toBe("Quarterly for [ClientName], with XXX auditors on staff.\n[image 1]");
      // The picture is copied out of the Word file, once, by its bytes.
      const [img] = r.metadata.images as { stored: string; mime: string }[];
      expect(img.mime).toBe("image/png");
      // A short answer beside its picture needs the picture; the cleanup list says so.
      expect(r.metadata.image_dependent).toBe(true);
      expect(fs.readFileSync(path.join(store, img.stored))).toEqual(PNG_1PX);
      expect(r.line_of_business_tags).toContain("DEBTNEXT");
      expect(r.metadata).toMatchObject({ labels: { line: "DEBTNEXT" }, written_for: ["CarMax"], blanks: ["XXX"], alert: "Specific for Current Client Only" });
      expect(r.usage_conditions).toBe("Specific for Current Client Only");

      // The tagging pass's plain title survives a re-import while the source title is unchanged.
      db.update(content_items)
        .set({ title: "Do you audit client accounts?", metadata: { ...r.metadata, retitled: { from: r.title, to: "Do you audit client accounts?", at: "2026-09-24" } } })
        .where(eq(content_items.origin_ref, "ccc333"))
        .run();
      await importAll(db, opts);
      expect(row().title).toBe("Do you audit client accounts?");
      expect(String(row().metadata.alternate_questions)).toContain("How often do you audit [ClientName]'s accounts?");

      // A bulk edit in the app sets topics, lines and the review date; a re-import leaves them.
      const set_in_app = { domain_tags: { at: "2026-09-24", by: "nikki.parker" }, line_of_business_tags: { at: "2026-09-24", by: "nikki.parker" }, next_review_due_at: { at: "2026-09-24", by: "nikki.parker" } };
      db.update(content_items)
        .set({ domain_tags: ["finance"], line_of_business_tags: ["ARM"], next_review_due_at: "2027-01-01T12:00:00.000Z", metadata: { ...row().metadata, set_in_app } })
        .where(eq(content_items.origin_ref, "ccc333"))
        .run();
      await importAll(db, opts);
      const after = row();
      expect(after.domain_tags).toEqual(["finance"]);
      expect(after.line_of_business_tags).toEqual(["ARM"]);
      expect(after.next_review_due_at).toBe("2027-01-01T12:00:00.000Z");
      expect(after.metadata.set_in_app).toEqual(set_in_app);
      expect(after.usage_conditions).toBe("Specific for Current Client Only");

      // A person's word that the entry is general (D-213) survives a re-import too.
      const one_client = { value: false, by: "neil.brooks", at: "2026-10-15T02:00:00.000Z" };
      db.update(content_items).set({ metadata: { ...after.metadata, one_client } }).where(eq(content_items.origin_ref, "ccc333")).run();
      await importAll(db, opts);
      expect(row().metadata.one_client).toEqual(one_client);

      // An approval in the app sets the review and recheck dates; a re-import of the older source row keeps them.
      db.update(content_items)
        .set({ last_reviewed_at: "2026-09-24T15:00:00.000Z", next_review_due_at: "2027-03-24T12:00:00.000Z", metadata: { ...after.metadata, set_in_app: undefined } })
        .where(eq(content_items.origin_ref, "ccc333"))
        .run();
      await importAll(db, opts);
      expect(row().last_reviewed_at).toBe("2026-09-24T15:00:00.000Z");
      expect(row().next_review_due_at).toBe("2027-03-24T12:00:00.000Z");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("leaves out a fact a person deleted in the app, and brings it back once Undo puts it back (D-539)", { timeout: 30_000 }, async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "retrieve-fact-delete-"));
    try {
      const db = openDb(":memory:");
      clearFixturePeople(db);
      const paths = await fixtures(dir);
      await importAll(db, paths);
      const at = { person_id: "p-nikki", actor_id: "nikki.lead", role: "super_admin" as const, via: "button" as const, correlation_id: "fact_delete-import" };
      const gone = deleteFact(db, at, { fact_id: "pulse-denial-overturn" });
      expect(gone).toMatchObject({ ok: true });
      await importAll(db, paths);
      expect(db.select().from(facts_registry).where(eq(facts_registry.fact_id, "pulse-denial-overturn")).get()).toBeUndefined();
      expect(undoFactDelete(db, { ...at, correlation_id: "fact_delete_undo-import" }, { batch: "fact_delete-import" })).toMatchObject({ ok: true });
      await importAll(db, paths);
      expect(db.select().from(facts_registry).where(eq(facts_registry.fact_id, "pulse-denial-overturn")).get()).toMatchObject({ value_text: "86%" });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("fails on a missing source unless told to skip it", async () => {
    await expect(importAll(openDb(":memory:"), { responsive: ["/nope/responsive.xlsx"], responsiveDocs: [] })).rejects.toThrow(/not found/);
  });
});

describe("importAll re-import (A8)", () => {
  it("keeps the version and the trust when the text is unchanged, and demotes an approved item whose text changed", { timeout: 30_000 }, async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "retrieve-reimport-"));
    try {
      const db = openDb(":memory:");
      await importAll(db, await fixtures(dir));
      const byRef = (ref: string) => db.select().from(content_items).all().find((r) => r.origin_ref === ref)!;
      const before = { address: byRef("aaa111"), mfa: byRef("bbb222") };
      for (const item of Object.values(before)) promoteContentItem(db, { content_item_id: item.content_item_id, to: "approved_trusted", actor_id: "nikki.parker" });

      await importAll(db, await fixtures(dir, "600 Virginia Drive"));

      // Unchanged (including the answer the library filled in): same version, still trusted, no new ledger row.
      const mfa = byRef("bbb222");
      expect(mfa.version).toBe(before.mfa.version);
      expect(mfa.trust_status).toBe("approved_trusted");
      expect(db.select().from(verification_ledger).where(eq(verification_ledger.content_item_id, mfa.content_item_id)).all()).toHaveLength(1);

      // Changed: new version, back to review, with a ledger row and an event naming the importer.
      const address = byRef("aaa111");
      expect(address.content_text_or_reference).toBe("600 Virginia Drive");
      expect(address.version).toBe(before.address.version + 1);
      expect(address.trust_status).toBe("review_needed");
      const ledger = db.select().from(verification_ledger).where(eq(verification_ledger.content_item_id, address.content_item_id)).all();
      expect(ledger.map((l) => `${l.from_trust_status}>${l.to_trust_status}@${l.actor_id}`)).toEqual([
        "imported_unreviewed>approved_trusted@nikki.parker",
        "approved_trusted>review_needed@retrieve.import",
      ]);
      const events = db.select().from(workflow_events).where(eq(workflow_events.related_object_id, address.content_item_id)).all();
      expect(events.map((e) => `${e.event_type}:${e.new_state}:${e.actor_id}`)).toContain("content.trust_status_changed:review_needed:retrieve.import");

      // D-051's caches ride a re-import; each checks the text it read, so they carry whatever changed.
      const caches = { family_judged: { "a:b": { p: 0.9, calibrated: true } }, facts_check: { text_hash: "x", at: "", flags: [], unregistered: 0, rules: 2 } };
      db.update(content_items)
        .set({ metadata: { ...(mfa.metadata as Record<string, unknown>), ...caches } })
        .where(eq(content_items.content_item_id, mfa.content_item_id))
        .run();
      await importAll(db, await fixtures(dir, "600 Virginia Drive"));
      expect(byRef("bbb222").metadata).toMatchObject(caches);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("demoteUnledgeredTrust (A7)", () => {
  it("demotes approved items with no ledger row, once, and leaves ledgered ones alone", () => {
    const db = openDb(":memory:");
    const add = (title: string, trust_status: "approved_with_conditions" | "imported_unreviewed") =>
      db.insert(content_items).values({ title, content_type: "fact", content_text_or_reference: title, content_hash: title, trust_status, origin: "kb_wiki" }).returning().get();
    const orphan = add("Certifications", "approved_with_conditions");
    const promoted = add("Promoted", "imported_unreviewed");
    promoteContentItem(db, { content_item_id: promoted.content_item_id, to: "approved_trusted", actor_id: "nikki.parker" });

    expect(demoteUnledgeredTrust(db)).toEqual([orphan.content_item_id]);
    expect(demoteUnledgeredTrust(db)).toEqual([]);
    const status = (id: string) => db.select().from(content_items).where(eq(content_items.content_item_id, id)).get()!.trust_status;
    expect(status(orphan.content_item_id)).toBe("review_needed");
    expect(status(promoted.content_item_id)).toBe("approved_trusted");
    const events = db.select().from(workflow_events).where(eq(workflow_events.related_object_id, orphan.content_item_id)).all();
    expect(events.map((e) => `${e.previous_state}>${e.new_state}@${e.actor_id}`)).toEqual(["approved_with_conditions>review_needed@retrieve.demoteUnledgeredTrust"]);
  });
});

describe("fixtureRegistryRows", () => {
  it("seeds the recon table with the overlay in place of the rows it replaces, so no effective fact says TSI holds HITRUST or ISO 27001", () => {
    const recon = fs.readFileSync(path.join(process.cwd(), "docs/recon/library-structure-2026-09-22.md"), "utf8");
    const table = recon.slice(recon.indexOf("**Full table, verbatim**"), recon.indexOf("## 5."));
    expect(parseFactsRegistry(table).map((r) => r.fact_id)).toEqual(expect.arrayContaining(["certifications", "company-headcount"]));
    const rows = fixtureRegistryRows(table);
    expect(rows.map((r) => r.fact_id)).not.toEqual(expect.arrayContaining(["certifications"]));
    expect(rows.map((r) => r.fact_id)).not.toEqual(expect.arrayContaining(["company-headcount"]));
    expect(rows.filter((r) => r.label === "Certifications")).toHaveLength(1);
    expect(rows.filter((r) => r.label === "Company headcount")).toHaveLength(1);
    const effective = effectiveFacts(rows);
    expect(effective.every((c) => c.superseded === null)).toBe(true);
    for (const { fact } of effective) {
      expect(fact.value_text).not.toMatch(/\bHITRUST\b(?!\s+aligned)/);
      expect(fact.value_text).not.toMatch(/\bISO\s*27001\b(?!\s+aligned)/);
    }
    expect(effective.find((c) => c.label === "Company headcount")?.fact.value_number).toBe(10000);
  });
});

describe("readFactsRegistry", () => {
  it("reads the real registry file when it is present", () => {
    const file =
      "/Users/connorlaughlin/Documents/Claude Cowork/TSI Marketing/knowledge/kb/wiki/current/00-corpus-governance/00-1-canonical-facts-registry.md";
    if (!fs.existsSync(file)) return;
    const rows = readFactsRegistry(file);
    expect(rows.filter((r) => r.source === "registry")).toHaveLength(23); // 22 rows, one split in two
    expect(rows.filter((r) => r.source === "demo_overlay")).toHaveLength(2);
  });
});
