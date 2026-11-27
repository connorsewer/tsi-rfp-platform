import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { evalCase, LABEL_CHARS } from "./eval-case";

function seeded() {
  const db = openDb(":memory:");
  const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "Collection Agency Services", issuer_name: "Harbor College" }).returning().get();
  const file = (name: string, extra: Partial<typeof S.package_items.$inferInsert> = {}) =>
    db
      .insert(S.package_items)
      .values({ rfp_id: rfp.rfp_id, source_type: "portal_download", original_filename: name, normalized_display_name: name, captured_by: "nikki.parker", storage_reference: `/data/packages/${name}`, ...extra })
      .returning()
      .get();
  const row = (ordinal: number, text: string, extra: Partial<typeof S.requirements.$inferInsert> = {}) =>
    db.insert(S.requirements).values({ rfp_id: rfp.rfp_id, ordinal, requirement_text: text, normalized_requirement: text, category: "general", ...extra }).run();
  return { db, rfp, file, row };
}

describe("D-450 replay case", () => {
  it("takes only the buyer's read files and addenda, never a price sheet or a reference copy", () => {
    // Item 4 S1: a terms file nobody chose for is Signet's, and Signet reads terms for their requirements (R1 keeps the obligations).
    const { db, rfp, file } = seeded();
    file("RFP 27-007.pdf", { document_type: "solicitation" });
    file("Addendum 1.pdf", { source_type: "addendum", document_type: "addendum" });
    file("Price Sheet.xlsx", { document_type: "pricing_form", requirements_source: true });
    file("Old terms.pdf", { document_type: "terms", version_status: "reference" });
    file("Insurance sample.pdf", { document_type: "terms" });
    const c = evalCase(db, rfp.rfp_id, "2026-11-09")!;
    expect(c.files.map((f) => [f.name, f.role])).toEqual([
      ["RFP 27-007.pdf", "solicitation"],
      ["Addendum 1.pdf", "addendum"],
      ["Insurance sample.pdf", "solicitation"],
    ]);
    expect(c.labels.files).toEqual({ "RFP 27-007.pdf": "solicitation", "Addendum 1.pdf": "addendum", "Insurance sample.pdf": "solicitation" });
  });

  it("gives a second file of the same name its place in the list, so neither overwrites the other", () => {
    const { db, rfp, file } = seeded();
    file("RFP.pdf", { document_type: "solicitation" });
    file("Addendum 1.pdf", { source_type: "addendum" });
    file("Addendum 1.pdf", { source_type: "addendum" });
    expect(evalCase(db, rfp.rfp_id, "2026-11-09")!.files.map((f) => f.name)).toEqual(["RFP.pdf", "Addendum 1.pdf", "Addendum 1 (3).pdf"]);
  });

  it("labels the confirmed list with only the fields the existing cases hold", () => {
    const { db, rfp, file, row } = seeded();
    file("RFP.pdf", { document_type: "solicitation" });
    row(1, "Scope of Work", { kind: "heading", heading_level: 1, source_label: "3" });
    row(2, "Describe your skip tracing process.", { source_label: "3.1", mandatory_level: "mandatory" });
    row(3, "Attach a certificate of insurance.", { source_label: "3.1", response_type: "file_upload" });
    row(4, "The College reserves the right to reject any proposal.", { kind: "boilerplate" });
    row(5, "A row people removed.", { status: "not_applicable" });
    row(6, "x".repeat(LABEL_CHARS + 50), { kind: "instruction" });
    const c = evalCase(db, rfp.rfp_id, "2026-11-09")!;
    expect(c.labels.requirements).toEqual([
      { id: "3", label: "3", kind: "heading", text: "Scope of Work" },
      { id: "3.1", label: "3.1", kind: "question", text: "Describe your skip tracing process.", mandatory: true },
      { id: "3.1#3", label: "3.1", kind: "question", text: "Attach a certificate of insurance.", form: true },
      { id: "row-4", label: null, text: "The College reserves the right to reject any proposal.", optional: true },
      { id: "row-5", label: null, kind: "instruction", text: "x".repeat(LABEL_CHARS) },
    ]);
    const allowed = new Set(Object.keys(JSON.parse(fs.readFileSync(path.resolve("evals/extraction/fau-itn-0008/labels.json"), "utf8")).requirements.flatMap((r: object) => Object.keys(r)).reduce((a: Record<string, 1>, k: string) => ({ ...a, [k]: 1 }), {})));
    for (const l of c.labels.requirements) for (const k of Object.keys(l)) expect(allowed).toContain(k);
  });
});

describe("the D-450 scripts never open a writable database", () => {
  it.each(["scripts/measures.ts", "scripts/export-eval-case.ts"])("%s", (script) => {
    const src = fs.readFileSync(path.resolve(script), "utf8");
    const opens = src.match(/new Database\([^)]*\)/g) ?? [];
    expect(opens).toHaveLength(1);
    expect(opens[0]).toContain("readonly: true");
    expect(opens[0]).toContain("fileMustExist: true");
    expect(src).toContain("rootOnLiveDb(");
    // openDb runs migrations and opens for writing.
    expect(src).not.toMatch(/\bopenDb\b|\bgetDb\b/);
  });
});
