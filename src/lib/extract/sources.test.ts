import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import { recordEvent } from "@/lib/domain/events";
import { document_chunks, jobs, package_items, portal_checklists, requirements, rfp_opportunities, source_references } from "@/lib/domain/schema";
import { correctPackageItem } from "@/lib/ingest/corrections";
import { addendumAdditions, readAddendumRequirements } from "@/lib/ingest/addendum-requirements";
import { readForRequirementsByDefault } from "@/lib/ingest/requirements-choice";
import { decomposeRequirements } from "./requirements";
import { markedSinceLastRead, NONE_MARKED, requirementFiles, requirementFilesOf, rowsFromUnreadFiles } from "./sources";
import { createExtractStubGateway } from "./stub-gateway";

function setup() {
  const db = openDb(":memory:");
  const rfp = db
    .insert(rfp_opportunities)
    .values({ rfp_name: "FAU", issuer_name: "Florida Atlantic University", package_completeness_state: "complete_attested", lifecycle_state: "package_ready" })
    .returning()
    .get();
  db.insert(portal_checklists).values({ rfp_id: rfp.rfp_id, package_complete: true, attested_by: "nikki.parker" }).run();
  return { db, rfp_id: rfp.rfp_id };
}

function addFile(db: Db, rfp_id: string, name: string, opts: { document_type?: string; requirements_source?: boolean | null; version_status?: "current" | "reference"; text?: string } = {}) {
  const id = db
    .insert(package_items)
    .values({
      rfp_id,
      source_type: "manual_upload",
      original_filename: name,
      normalized_display_name: name,
      captured_by: "nikki.parker",
      storage_reference: `unused/${name}`,
      document_type: opts.document_type ?? "unknown",
      version_status: opts.version_status ?? "current",
      requirements_source: opts.requirements_source ?? null,
    })
    .returning()
    .get().package_item_id;
  const text = opts.text ?? `${name}: 1.1 Describe your approach.`;
  db.insert(document_chunks).values({ package_item_id: id, rfp_id, ordinal: 0, locator_type: "page", locator_value: "page 1", text, char_count: text.length }).run();
  return id;
}

/** Every passage a question: the stub's own reading. */
const ok = (_requirement_text: string) => ({});

/** The files a stub gateway was shown, by the name each document segment opens with. */
const shown = (gateway: ReturnType<typeof createExtractStubGateway>) => [
  ...new Set(gateway.calls.filter((c) => c.task_id === "AI-TASK-036").map((c) => (c.input as { file: { name: string } }).file.name)),
];

const row = (name: string, over: Partial<Parameters<typeof requirementFilesOf>[0][number]> = {}) => ({
  package_item_id: name,
  original_filename: name,
  normalized_display_name: name,
  document_type: "unknown",
  version_status: "current" as const,
  requirements_source: null,
  supersedes_package_item_id: null,
  ...over,
});

describe("requirementFilesOf", () => {
  it("reads what a person marked Read, and Signet's answer from the type when nobody chose (item 4 S1)", () => {
    const files = requirementFilesOf([
      row("RFP.pdf", { document_type: "solicitation" }),
      row("Form.pdf", { requirements_source: true }),
      row("Terms.pdf", { document_type: "terms" }),
      row("Exhibit B.pdf", { document_type: "attachment" }),
      row("scan0001.pdf"),
      row("Addendum 1.pdf", { document_type: "addendum" }),
      row("Price form.pdf", { document_type: "pricing_form" }),
      row("Signature form.docx", { document_type: "submission_form" }),
      row("Price sheet.xlsx", { document_type: "pricing_form" }),
      row("Vendor form.xlsx", { document_type: "submission_form" }),
      row("Declined.pdf", { document_type: "solicitation", requirements_source: false }),
    ]);
    expect(files.chosen).toEqual(["RFP.pdf", "Form.pdf", "Terms.pdf", "Exhibit B.pdf", "scan0001.pdf", "Price sheet.xlsx", "Vendor form.xlsx"]);
  });

  it("keeps reading a file nobody chose for that a read already used, so a bid in flight loses no rows", () => {
    const rows = [row("RFP.pdf", { document_type: "solicitation" }), row("Price form.pdf", { document_type: "pricing_form" })];
    expect(requirementFilesOf(rows).chosen).toEqual(["RFP.pdf"]);
    expect(requirementFilesOf(rows, new Set(["Price form.pdf"])).chosen).toEqual(["RFP.pdf", "Price form.pdf"]);
  });

  it("keeps the rule an RFP was read under when it has rows but no recorded read", () => {
    const rows = [row("RFP.pdf", { document_type: "solicitation" }), row("Terms.pdf", { document_type: "terms" }), row("Exhibit.pdf", { document_type: "attachment" }), row("Q.xlsx", { document_type: "pricing_form" })];
    expect(requirementFilesOf(rows, "legacy").chosen).toEqual(["RFP.pdf", "Q.xlsx"]);
  });

  it("never reads a file marked Not read, even as the fallback (FAU: the Q&A was the only file)", () => {
    expect(requirementFilesOf([row("Q&A.pdf", { requirements_source: false })])).toEqual({ chosen: [], fallback: [], none_marked: true });
    const typed = requirementFilesOf([row("Q&A.pdf", { document_type: "questionnaire", requirements_source: false }), row("Notes.pdf", { document_type: "addendum" })]);
    expect(typed.chosen).toEqual([]);
    expect(typed.fallback).toEqual(["Notes.pdf"]);
    expect(typed.none_marked).toBe(false);
  });

  it("skips a Reference version and a copy a later file replaced, whatever was chosen", () => {
    const files = requirementFilesOf([
      row("Old RFP.pdf", { requirements_source: true }),
      row("RFP.pdf", { requirements_source: true, supersedes_package_item_id: "Old RFP.pdf" }),
      row("Prior response.pdf", { requirements_source: true, version_status: "reference" }),
    ]);
    expect(files.chosen).toEqual(["RFP.pdf"]);
  });
});

describe("decomposeRequirements reads only the files requirements come from", () => {
  it("leaves out a Q&A file marked Not read and reads the RFP", async () => {
    const { db, rfp_id } = setup();
    addFile(db, rfp_id, "FAU-QA.pdf", { document_type: "questionnaire", requirements_source: false });
    addFile(db, rfp_id, "FAU-RFP.pdf", { requirements_source: true });
    const gateway = createExtractStubGateway({ outputs: ok("Describe your approach.") });
    await decomposeRequirements(db, gateway, rfp_id, "c1");
    expect(shown(gateway)).toEqual(["FAU-RFP.pdf"]);
  });

  it("stops with a sentence when every file is marked Not read", async () => {
    const { db, rfp_id } = setup();
    addFile(db, rfp_id, "FAU-QA.pdf", { requirements_source: false });
    const gateway = createExtractStubGateway({ outputs: ok("Describe your approach.") });
    const r = await decomposeRequirements(db, gateway, rfp_id, "c1");
    expect(r).toMatchObject({ status: "skipped", reason: NONE_MARKED });
    expect(gateway.calls).toHaveLength(0);
  });

  it("still reads every untyped file when nobody chose and nothing is typed (unchanged)", async () => {
    const { db, rfp_id } = setup();
    addFile(db, rfp_id, "A.pdf");
    addFile(db, rfp_id, "B.pdf");
    const gateway = createExtractStubGateway({ outputs: ok("Describe your approach.") });
    await decomposeRequirements(db, gateway, rfp_id, "c1");
    expect(shown(gateway).sort()).toEqual(["A.pdf", "B.pdf"]);
  });
});

describe("rowsFromUnreadFiles", () => {
  it("counts live rows cited only from a file no longer read", () => {
    const { db, rfp_id } = setup();
    const qa = addFile(db, rfp_id, "FAU-QA.pdf", { requirements_source: false });
    const rfp = addFile(db, rfp_id, "FAU-RFP.pdf", { requirements_source: true });
    const ref = (id: string) =>
      db.insert(source_references).values({ source_object_type: "package_item", source_object_id: id, locator_type: "page", locator_value: "page 1", captured_by: "t" }).returning().get().source_reference_id;
    const add = (text: string, refs: string[], status?: "not_applicable") => db.insert(requirements).values({ rfp_id, requirement_text: text, normalized_requirement: text.toLowerCase(), category: "experience", source_reference_ids: refs, ...(status ? { status } : {}) }).run();
    add("From the Q&A", [ref(qa)]);
    add("From the Q&A too", [ref(qa), ref(qa)]);
    add("From both", [ref(qa), ref(rfp)]);
    add("From the RFP", [ref(rfp)]);
    add("Added by hand", []);
    add("Removed", [ref(qa)], "not_applicable");
    expect(Object.fromEntries(rowsFromUnreadFiles(db, rfp_id))).toEqual({ [qa]: 2 });
  });
});

describe("markedSinceLastRead", () => {
  it("names a file a person marked Read after the last read, until the next read", () => {
    const { db, rfp_id } = setup();
    addFile(db, rfp_id, "FAU-QA.pdf");
    const rfp = addFile(db, rfp_id, "FAU-RFP.pdf");
    const read = (at: string) => db.insert(jobs).values({ kind: "extraction", rfp_id, correlation_id: `c-${at}`, status: "succeeded", finished_at: at }).run();
    read("2000-01-01T00:00:00.000Z");
    expect(markedSinceLastRead(db, rfp_id)).toEqual([]);
    correctPackageItem(db, { rfp_id, package_item_id: rfp, actor_id: "nikki.parker", document_type: "unknown", version_status: "current", required_for_response: false, requirements_source: true });
    expect(markedSinceLastRead(db, rfp_id)).toEqual([rfp]);
    db.insert(jobs).values({ kind: "reread", rfp_id, correlation_id: "c-later", status: "succeeded", finished_at: "2999-01-01T00:00:00.000Z" }).run();
    expect(markedSinceLastRead(db, rfp_id)).toEqual([]);
  });
});

describe("markedSinceLastRead with no finished read on record", () => {
  // D-283: a list made before reads were jobs dates from its first row, so a file marked after it still waits.
  it("counts from the list's first row", () => {
    const { db, rfp_id } = setup();
    const rfp = addFile(db, rfp_id, "FAU-RFP.pdf");
    expect(markedSinceLastRead(db, rfp_id)).toEqual([]);
    db.insert(requirements).values({ rfp_id, requirement_text: "Earlier question", normalized_requirement: "earlier question", category: "experience", created_at: "2000-01-01T00:00:00.000Z" }).run();
    expect(markedSinceLastRead(db, rfp_id)).toEqual([]);
    correctPackageItem(db, { rfp_id, package_item_id: rfp, actor_id: "nikki.parker", document_type: "unknown", version_status: "current", required_for_response: false, requirements_source: true });
    expect(markedSinceLastRead(db, rfp_id)).toEqual([rfp]);
  });
});

describe("the choice on a file", () => {
  it("is a correction a person records, and the inventory's type rule stops applying", () => {
    const { db, rfp_id } = setup();
    const qa = addFile(db, rfp_id, "FAU-QA.pdf", { document_type: "questionnaire" });
    expect(requirementFiles(db, rfp_id).chosen).toEqual([qa]);
    const r = correctPackageItem(db, { rfp_id, package_item_id: qa, actor_id: "nikki.parker", document_type: "questionnaire", version_status: "current", required_for_response: false, requirements_source: false });
    expect(r.ok).toBe(true);
    expect(requirementFiles(db, rfp_id).chosen).toEqual([]);
    expect(db.select({ s: package_items.requirements_source }).from(package_items).where(eq(package_items.package_item_id, qa)).get()?.s).toBe(false);
  });

  it("keeps an addendum marked either way out of the addendum's new questions", async () => {
    const { db, rfp_id } = setup();
    db.insert(requirements).values({ rfp_id, requirement_text: "Earlier question", normalized_requirement: "earlier question", category: "experience", created_at: "2000-01-01T00:00:00.000Z" }).run();
    const later = addFile(db, rfp_id, "Addendum-1.pdf", { requirements_source: true });
    recordEvent(db, {
      rfp_id,
      event_type: "package_item.addendum_requirements_read",
      actor_type: "system",
      actor_id: "t",
      correlation_id: "t",
      related_object_type: "package_item",
      related_object_id: later,
      metadata: { proposals: [{ key: "new question", source_label: null, requirement_text: "New question" }] },
    });
    expect(addendumAdditions(db, rfp_id, later)).toEqual([]);
    const fresh = addFile(db, rfp_id, "Addendum-2.pdf", { requirements_source: false });
    const gateway = createExtractStubGateway({ outputs: ok("New question") });
    expect(await readAddendumRequirements(db, gateway, rfp_id, [fresh], "c")).toBe(0);
    expect(gateway.calls).toHaveLength(0);
  });
});

describe("readForRequirementsByDefault", () => {
  it("ticks the RFP and leaves Q&A, addenda, exhibits and pricing unticked on an RFP with nothing read yet", () => {
    expect(readForRequirementsByDefault("FAU RFP 26-14.pdf", false)).toBe(true);
    for (const name of ["FAU Q&A.pdf", "Questions and Answers.docx", "Q and A responses.pdf", "Addendum 1.pdf", "Amendment 2.pdf", "Exhibit B.pdf", "Attachment C.xlsx", "Pricing form.xlsx"]) {
      expect(readForRequirementsByDefault(name, false), name).toBe(false);
    }
    expect(readForRequirementsByDefault("Quality and Assurance.pdf", false)).toBe(true);
  });

  it("leaves every file unticked once requirements are read", () => {
    expect(readForRequirementsByDefault("FAU RFP.pdf", true)).toBe(false);
  });
});
