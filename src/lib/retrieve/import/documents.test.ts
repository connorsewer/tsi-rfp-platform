import { clearFixturePeople } from "@/test/people";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { openDb } from "@/lib/domain/db";
import { content_items, domain_owners, people, verification_ledger } from "@/lib/domain/schema";
import { makeDocxFixture, makeResumeDocxFixture } from "@/lib/ingest/__fixtures__/make";
import { parseBlocks } from "@/lib/text/rich";
import { setDocumentDetails } from "@/lib/library/document-details";
import { shelfOf } from "@/lib/library/shelves";
import { classifyDocument, parseLooseDate } from "./document-classify";
import { DOCUMENT_ORIGIN, extractDocumentText, importDocuments } from "./documents";
import { routeToOwner } from "@/lib/review/sme";
import { areaKey, coverFor } from "@/lib/people/directory";
import { importSmeRoster } from "./index";
import { readSmeRoster } from "./sme-list";

/** A one-page PDF whose page says `text`. Hand-built; pdfjs rebuilds the xref table itself. */
function tinyPdf(text: string): Buffer {
  const stream = `BT /F1 18 Tf 72 720 Td (${text}) Tj ET`;
  return Buffer.from(
    [
      "%PDF-1.4",
      "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj",
      "2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj",
      "3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >> endobj",
      `4 0 obj << /Length ${stream.length} >> stream\n${stream}\nendstream endobj`,
      "5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj",
      "trailer << /Root 1 0 R >>",
      "%%EOF",
    ].join("\n"),
  );
}

describe("classifyDocument", () => {
  it("reads type, entity and expiry from a certificate filename", () => {
    const f = classifyDocument("Insurance and W-9/Certificate of Insurance - TSI Canada - exp 2027-03-31.pdf");
    expect(f).toMatchObject({ shelf: "insurance_and_tax", doc_type: "insurance_certificate", entity: "TSI Canada", valid_through: "2027-03-31", year: 2027, archived: false });
  });

  it("files a W-9 on the insurance and tax shelf, TSI by default", () => {
    expect(classifyDocument("IT Attachments/W9 TSI Carol Stream 2026.pdf")).toMatchObject({ doc_type: "w9", entity: "TSI", year: 2026 });
  });

  it("reads SOC and AOC reports as certifications and keeps the latest year", () => {
    expect(classifyDocument("Compliance and Certifications/SOC 2 Type 2 Report 2025-2026.pdf")).toMatchObject({ shelf: "certifications", doc_type: "soc_report", year: 2026 });
    expect(classifyDocument("Compliance/PCI AOC 6-1-25 to 6-1-26.pdf")).toMatchObject({ doc_type: "pci_aoc", valid_through: "2026-06-01", dated: "2025-06-01" });
  });

  it("uses the folder when the filename says nothing, and names the person on a resume", () => {
    const f = classifyDocument("Key Personnel Resumes/Operations/Jane Q Smith - new format.docx");
    expect(f).toMatchObject({ shelf: "people", doc_type: "resume", person: "Jane Smith", folder: "Operations" });
  });

  it("names the person in the team's 'Resume - vertical - name' files, not the vertical (D-639)", () => {
    expect(classifyDocument("Resume - BPO - Jane Doe.docx")).toMatchObject({ doc_type: "resume", person: "Jane Doe" });
    expect(classifyDocument("Jane Doe Resume.docx")).toMatchObject({ doc_type: "resume", person: "Jane Doe" });
    expect(classifyDocument("Resume - Jane Doe.pdf")).toMatchObject({ doc_type: "resume", person: "Jane Doe" });
    expect(classifyDocument("Jane Doe - Resume - 2024.docx")).toMatchObject({ doc_type: "resume", person: "Jane Doe" });
    expect(classifyDocument("Proposal - 2024 - Final.pdf")).toMatchObject({ person: null });
    expect(classifyDocument("Bio - Healthcare - Mary Ann Poe.pdf")).toMatchObject({ doc_type: "bio", person: "Mary Ann Poe" });
    expect(classifyDocument("Jordan Rivers - Resume.docx").person).toBe("Jordan Rivers");
  });

  it("marks anything under Archive as archived", () => {
    expect(classifyDocument("Compliance/Archive/PCI AOC 2024.pdf").archived).toBe(true);
  });

  it("groups versions of one document under one family key", () => {
    const a = classifyDocument("Compliance/PCI AOC - TSI - 2025.pdf").family_key;
    const b = classifyDocument("Compliance/PCI AOC - TSI - 2026 final.pdf").family_key;
    const canada = classifyDocument("Compliance/PCI AOC - TSI Canada - 2026.pdf").family_key;
    expect(a).toBe(b);
    expect(canada).not.toBe(a);
  });

  it("falls back to Other documents", () => {
    expect(classifyDocument("Misc/Holiday schedule.pdf")).toMatchObject({ shelf: "documents", doc_type: "document" });
  });

  it("parses the date shapes Joana is likely to type", () => {
    expect(parseLooseDate("2027-3-31")).toBe("2027-03-31");
    expect(parseLooseDate("3/31/2027")).toBe("2027-03-31");
    expect(parseLooseDate("6-1-27")).toBe("2027-06-01");
    expect(parseLooseDate("Mar 31, 2027")).toBe("2027-03-31");
    expect(parseLooseDate("2/30/2027")).toBeNull();
  });
});

async function smeSheet(file: string, header: string[], rows: string[][]) {
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet("Sheet1");
  sheet.addRow(["TSI RFP SME/Contributor List"]);
  sheet.addRow(header);
  for (const r of rows) sheet.addRow(r);
  await book.xlsx.writeFile(file);
}

describe("readSmeRoster", () => {
  it("reads the by-subject layout with backups and flags gaps", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sme-"));
    const file = path.join(dir, "SME List.xlsx");
    await smeSheet(file, ["Subject Area", "SME", "Title", "Phone", "Email", "Backup", "Backup Phone", "Backup Email"], [
      ["Information security questionnaires", "Pat Lee", "CISO", "555-0100", "pat.lee@example.com", "Sam Roe", "555-0101", "sam.roe@example.com"],
      ["Pricing", "Alex Kim", "VP Finance", "", "alex.kim@example.com", "", "", ""],
    ]);
    const r = await readSmeRoster(file);
    expect(r.layout).toBe("by_subject");
    expect(r.assignments).toContainEqual(expect.objectContaining({ name: "Sam Roe", domain: "information_security", role: "backup", subject: "Information security questionnaires" }));
    expect(r.assignments).toContainEqual(expect.objectContaining({ name: "Alex Kim", domain: "pricing", role: "primary" }));
    expect(r.warnings.join(" ")).toMatch(/Pricing" has no backup/);
    expect(r.warnings.join(" ")).toMatch(/Alex Kim has no phone/);
  });
});

describe("the subject-area-first SME map", () => {
  const HEADER = ["Function", "Subject area", "Covers", "Library domain", "Segment", "Department", "Team", "Person", "Title", "Role", "Phone", "Email", "Flag", "Note"];
  async function mapFile() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sme-map-"));
    const file = path.join(dir, "SME map by subject area.xlsx");
    const book = new ExcelJS.Workbook();
    book.addWorksheet("Read me").addRow(["Read each row as subject area > department > team > person."]);
    const sheet = book.addWorksheet("Responsibility map");
    sheet.addRow(HEADER);
    for (const r of [
      ["Security", "Information security", "Questionnaires", "information_security", "All", "Client Audits", "Client Audits", "Dana Smith", "Manager", "Owner", "555-0300", "dana@example.com", "", ""],
      ["Security", "Information security", "Technical questions", "information_security", "All", "InfoSec", "InfoSec", "Gale Barr", "CISO", "Owner", "555-0301", "gale@example.com", "Leaving", ""],
      ["Security", "Information security", "Sign-off", "information_security", "All", "IT", "IT Leadership", "Pat Peters", "CIO", "Backup", "555-0302", "pat@example.com", "", ""],
      ["Security", "Information security", "Sign-off", "information_security", "All", "IT", "IT Leadership", "Matt Hill", "SVP IT", "Approver", "555-0303", "matt@example.com", "", ""],
      ["Finance", "Pricing", "Cost proposals", "pricing", "All", "Finance", "Pricing Team", "(not on list)", "", "Owner", "", "", "Gap", ""],
      ["Legal", "Contracts", "Insurance requests", "legal", "All", "Legal", "Legal", "Broker Person", "", "Routes to", "", "broker@example.com", "", ""],
      ["Ops", "Operations", "Canadian collections", "", "TSI Canada", "Operations", "Canada Ops", "Lee Wong", "Director", "Owner", "None", "lee@example.com", "No phone", ""],
      ["Internal", "Internal tools", "ChatGPT access", "(not RFP content)", "All", "Marketing", "Marketing", "Julie Burke", "Analyst", "Contributor", "555-0304", "julie@example.com", "", ""],
    ]) sheet.addRow(r);
    await book.xlsx.writeFile(file);
    return file;
  }

  it("reads roles, segments and leavers, and lists the gaps", async () => {
    const r = await readSmeRoster(await mapFile());
    expect(r.layout).toBe("by_role");
    expect(r.leaving).toEqual(["Gale Barr"]);
    expect(r.contacts.map((c) => c.name)).not.toContain("Broker Person");
    expect(r.contacts.find((c) => c.name === "Pat Peters")).toMatchObject({ department: "IT / IT Leadership", phone: "555-0302" });
    expect(r.assignments).toContainEqual(expect.objectContaining({ name: "Pat Peters", domain: "information_security", role: "backup", subject: "Information security: Sign-off" }));
    expect(r.assignments).toContainEqual(expect.objectContaining({ name: "Matt Hill", role: "approver" }));
    expect(r.assignments).toContainEqual(expect.objectContaining({ name: "Lee Wong", role: "primary", line_of_business: "TSI_CANADA", domain: "service_and_solution" }));
    expect(r.assignments.some((a) => a.name === "Julie Burke")).toBe(false);
    const notes = r.warnings.join("\n");
    expect(notes).toMatch(/"Cost proposals" has no named owner/);
    expect(notes).toMatch(/Information security: Gale Barr is leaving\./);
    expect(notes).toMatch(/Operations, TSI Canada has no backup/);
    expect(notes).toMatch(/Lee Wong has no phone/);
  });

  it("keeps one current owner per subject area when the list names an owner for a taken area (D-614)", async () => {
    const db = openDb(":memory:");
    const file = await mapFile();
    const named = (await readSmeRoster(file)).assignments.find((a) => a.name === "Dana Smith" && a.role === "primary")!;
    const keeper = db.insert(people).values({ name: "Area Keeper" }).returning().get();
    db.insert(domain_owners).values({ person_id: keeper.person_id, domain: named.domain, subdomain: named.subject, line_of_business: named.line_of_business, role_type: "primary" }).run();
    await importSmeRoster(db, file, new Date("2026-09-24T12:00:00Z"));
    const rows = db.select().from(domain_owners).all().length;
    // Read again, the owner the list named joins once as a contributor and adds nothing more.
    expect(await importSmeRoster(db, file, new Date("2026-09-25T12:00:00Z"))).toMatchObject({ owners_added: 0 });
    expect(db.select().from(domain_owners).all()).toHaveLength(rows);
    const owners = new Map<string, string[]>();
    for (const o of db.select().from(domain_owners).all()) {
      if (o.effective_to || o.role_type !== "primary") continue;
      owners.set(areaKey(o), [...(owners.get(areaKey(o)) ?? []), o.person_id]);
    }
    expect([...owners.values()].filter((ids) => ids.length > 1)).toEqual([]);
    expect(coverFor(db, named.domain, { subject: named.subject, lob: named.line_of_business }).owner?.name).toBe("Area Keeper");
  });

  it("ends a leaver's current ownership and routes around them", async () => {
    const db = openDb(":memory:");
    const gale = db.insert(people).values({ name: "Gale Barr", email: "gale@example.com" }).returning().get();
    db.insert(domain_owners).values({ person_id: gale.person_id, domain: "information_security", role_type: "primary" }).run();
    const r = await importSmeRoster(db, await mapFile(), new Date("2026-09-24T12:00:00Z"));
    expect(r.owners_ended).toBe(1);
    expect(db.select().from(domain_owners).where(eq(domain_owners.person_id, gale.person_id)).get()?.effective_to).toBe("2026-09-24T12:00:00.000Z");
    expect(routeToOwner(db, "information_security").name).toBe("Dana Smith");
    const again = await importSmeRoster(db, await mapFile());
    expect(again).toMatchObject({ people_added: 0, owners_added: 0, owners_ended: 0 });
  });
});

describe("a Word document's text in the library (D-638)", () => {
  it("keeps every row of a Word table, each paragraph and bullet in a cell on its own line", async () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "resume-")), "Resume - BPO - Robin Example.docx");
    await makeResumeDocxFixture(file);
    const { status, text } = await extractDocumentText(file);
    expect(status).toBe("text");
    const tables = parseBlocks(text).filter((b) => b.type === "table");
    expect(tables).toHaveLength(1);
    expect(tables[0]).toMatchObject({
      header: false,
      rows: [
        ["Category", "Description"],
        ["Name | Title", "Robin Example, Senior Customer Service Representative"],
        ["Responsibilities", "• Handles inbound calls\n• Explains billing details\n• Schedules field appointments"],
        ["Experience", "7 years\nHas served as an agent since 2024."],
      ],
    });
  });
});

describe("importDocuments", () => {
  async function folder() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "sharepoint-"));
    const put = (rel: string, data: Buffer | string) => {
      fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
      fs.writeFileSync(path.join(root, rel), data);
    };
    put("Compliance and Certifications/PCI AOC - TSI - 2025.pdf", tinyPdf("Attestation of Compliance 2025"));
    put("Compliance and Certifications/PCI AOC - TSI - 2026.pdf", tinyPdf("Attestation of Compliance 2026"));
    put("Compliance and Certifications/Archive/SOC 2 Report 2023.pdf", tinyPdf("SOC 2 Type 2 2023"));
    put("Insurance and W-9/Certificate of Insurance - TSI Canada - exp 2025-01-31.pdf", tinyPdf("Certificate of liability insurance"));
    put("Insurance and W-9/Scan of W-9 2026.pdf", tinyPdf(""));
    put("Templates/2026 Cover Letter Template.txt", "Dear [ClientName], thank you for the opportunity.");
    put(".DS_Store", "junk");
    fs.mkdirSync(path.join(root, "Key Personnel Resumes/Executive"), { recursive: true });
    fs.mkdirSync(path.join(root, "Process Documents"), { recursive: true });
    await makeDocxFixture(path.join(root, "Key Personnel Resumes/Executive/Jordan Rivers - Resume.docx"));
    await smeSheet(path.join(root, "Process Documents/TSI RFP SME List 2026.xlsx"), ["Subject Area", "SME", "Title", "Phone", "Email", "Backup", "Backup Phone", "Backup Email"], [
      ["Insurance and bonding", "Riley Park", "Risk Manager", "555-0200", "riley.park@example.com", "Casey Diaz", "555-0201", "casey.diaz@example.com"],
    ]);
    return root;
  }

  it("files every document on its shelf with its dates, text and trust, and reruns cleanly", async () => {
    const root = await folder();
    const store = fs.mkdtempSync(path.join(os.tmpdir(), "library-store-"));
    const db = openDb(":memory:");
    clearFixturePeople(db);
    const now = new Date("2026-09-23T12:00:00Z");
    const r = await importDocuments(db, { root, storeDir: store, now });

    expect(r.files_seen).toBe(8);
    expect(r.added).toBe(8);
    expect(r.by_shelf).toMatchObject({ certifications: 3, insurance_and_tax: 2, people: 2, templates: 1 });
    expect(r.archived).toBe(1);
    expect(r.expired).toEqual(["Insurance and W-9/Certificate of Insurance - TSI Canada - exp 2025-01-31.pdf"]);
    expect(r.superseded).toEqual([{ file: "Compliance and Certifications/PCI AOC - TSI - 2025.pdf", by: "Compliance and Certifications/PCI AOC - TSI - 2026.pdf" }]);
    expect(r.no_text).toEqual(["Insurance and W-9/Scan of W-9 2026.pdf"]);

    const rows = db.select().from(content_items).where(eq(content_items.origin, DOCUMENT_ORIGIN)).all();
    const byRef = new Map(rows.map((x) => [x.origin_ref, x]));
    const aoc = byRef.get("Compliance and Certifications/PCI AOC - TSI - 2026.pdf")!;
    expect(aoc.content_type).toBe("attachment");
    expect(aoc.trust_status).toBe("imported_unreviewed");
    expect(aoc.content_text_or_reference).toContain("Attestation of Compliance 2026");
    expect(aoc.next_review_due_at).toBe("2026-12-31T12:00:00.000Z");
    expect(shelfOf(aoc)).toBe("certifications");
    const file = (aoc.metadata as { file: { stored: string } }).file;
    expect(fs.existsSync(path.join(store, file.stored))).toBe(true);

    expect(byRef.get("Compliance and Certifications/PCI AOC - TSI - 2025.pdf")!.trust_status).toBe("superseded");
    // D-613: the version rule's move is in the verification history too.
    const older = byRef.get("Compliance and Certifications/PCI AOC - TSI - 2025.pdf")!;
    expect(db.select().from(verification_ledger).where(eq(verification_ledger.content_item_id, older.content_item_id)).all()).toMatchObject([{ from_trust_status: "imported_unreviewed", to_trust_status: "superseded", actor_id: "retrieve.importDocuments" }]);
    expect(byRef.get("Compliance and Certifications/Archive/SOC 2 Report 2023.pdf")!.trust_status).toBe("archived");
    const coi = byRef.get("Insurance and W-9/Certificate of Insurance - TSI Canada - exp 2025-01-31.pdf")!;
    expect(coi.trust_status).toBe("stale");
    expect(coi.line_of_business_tags).toEqual(["TSI_CANADA"]);
    expect(coi.next_review_due_at).toBe("2025-01-31T12:00:00.000Z");
    expect(byRef.get("Key Personnel Resumes/Executive/Jordan Rivers - Resume.docx")!.metadata).toMatchObject({ person: "Jordan Rivers", folder: "Executive", doc_type: "resume" });

    // The SME list in the folder fills people (with phones) and a backup owner.
    expect(r.sme_lists[0]).toMatchObject({ people_added: 2 });
    const casey = db.select().from(people).where(eq(people.name, "Casey Diaz")).get()!;
    expect(casey.phone).toBe("555-0201");
    expect(db.select().from(domain_owners).where(eq(domain_owners.person_id, casey.person_id)).all()[0]).toMatchObject({ role_type: "backup", subdomain: "Insurance and bonding" });

    // Rerun: nothing new, a moved file keeps its item, a person's decision stands.
    db.update(content_items).set({ trust_status: "approved_trusted" }).where(eq(content_items.content_item_id, aoc.content_item_id)).run();
    fs.mkdirSync(path.join(root, "Templates/2026"), { recursive: true });
    fs.renameSync(path.join(root, "Templates/2026 Cover Letter Template.txt"), path.join(root, "Templates/2026/Cover Letter Template 2026.txt"));
    const again = await importDocuments(db, { root, storeDir: store, now });
    expect(again.added).toBe(0);
    expect(again.updated).toBe(8);
    expect(again.missing).toEqual([]);
    expect(db.select().from(content_items).where(eq(content_items.origin, DOCUMENT_ORIGIN)).all()).toHaveLength(8);
    expect(db.select().from(content_items).where(eq(content_items.content_item_id, aoc.content_item_id)).get()!.trust_status).toBe("approved_trusted");
    expect(db.select().from(people).all()).toHaveLength(2);
    // Builds real .docx, .pdf and .xlsx files: about 3 s alone, past the 5 s default on a busy CI runner.
  }, 30_000);

  it("keeps the live copy when Archive holds the same file (adversarial H10)", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "library-archive-"));
    fs.mkdirSync(path.join(root, "Compliance/Archive"), { recursive: true });
    fs.writeFileSync(path.join(root, "Compliance/Archive/Insurance Summary.txt"), "Coverage summary, same bytes.");
    fs.writeFileSync(path.join(root, "Compliance/Insurance Summary.txt"), "Coverage summary, same bytes.");
    const db = openDb(":memory:");
    const r = await importDocuments(db, { root, storeDir: fs.mkdtempSync(path.join(os.tmpdir(), "library-store-")), now: new Date("2026-09-23T12:00:00Z") });
    expect(r.duplicates).toEqual([{ file: "Compliance/Archive/Insurance Summary.txt", same_as: "Compliance/Insurance Summary.txt" }]);
    const items = db.select().from(content_items).where(eq(content_items.origin, DOCUMENT_ORIGIN)).all();
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ origin_ref: "Compliance/Insurance Summary.txt" });
    expect(items[0].trust_status).not.toBe("archived");
  });
});

describe("a document's details set in the app (D-213)", () => {
  it("survives a re-import: the date, its recheck and expiry, the entity and its line of business", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "library-details-"));
    fs.mkdirSync(path.join(root, "Insurance and W-9"), { recursive: true });
    fs.writeFileSync(path.join(root, "Insurance and W-9/Certificate of Insurance - TSI Canada - exp 2025-01-31.txt"), "Certificate of liability insurance.");
    const db = openDb(":memory:");
    const opts = { root, storeDir: fs.mkdtempSync(path.join(os.tmpdir(), "library-store-")), now: new Date("2026-09-23T12:00:00Z") };
    await importDocuments(db, opts);
    const row = () => db.select().from(content_items).where(eq(content_items.origin, DOCUMENT_ORIGIN)).get()!;
    expect(row()).toMatchObject({ trust_status: "stale", next_review_due_at: "2025-01-31T12:00:00.000Z", line_of_business_tags: ["TSI_CANADA"] });

    const r = setDocumentDetails(db, { content_item_id: row().content_item_id, valid_through: "2027-01-31", entity: "TSI", actor_id: "joana.x", today: "2026-09-23" });
    expect(r).toMatchObject({ ok: true, message: "Valid-through date and entity saved. It no longer reads as expired." });
    const set = { trust_status: "imported_unreviewed", next_review_due_at: "2027-01-31T12:00:00.000Z", line_of_business_tags: ["OTHER"] };
    expect(row()).toMatchObject(set);
    expect(row().metadata).toMatchObject({ valid_through: "2027-01-31", entity: "TSI", review_due_basis: "valid-through date set in the app" });

    await importDocuments(db, opts);
    expect(row()).toMatchObject(set);
    expect(row().metadata).toMatchObject({ valid_through: "2027-01-31", entity: "TSI", set_in_app: { valid_through: { by: "joana.x" }, entity: { by: "joana.x" } } });
  });
});
