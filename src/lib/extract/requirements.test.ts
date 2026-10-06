import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { asc, eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import { document_chunks, package_items, portal_checklists, required_artifacts, requirements, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { makeXlsxFixture } from "@/lib/ingest/__fixtures__/make";
import { decomposeRequirements, isNoise, listItemKeys, sameKey, withoutLabel } from "./requirements";
import { createExtractStubGateway } from "./stub-gateway";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "extract-req-"));
afterAll(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

function setup() {
  const db = openDb(":memory:");
  const rfp = db
    .insert(rfp_opportunities)
    .values({ rfp_name: "Requirements test", issuer_name: "Issuer", package_completeness_state: "complete_attested", lifecycle_state: "package_ready" })
    .returning()
    .get();
  db.insert(portal_checklists).values({ rfp_id: rfp.rfp_id, package_complete: true, attested_by: "nikki.parker" }).run();
  return { db, rfp_id: rfp.rfp_id };
}

function addItem(
  db: Db,
  rfp_id: string,
  opts: { name: string; document_type: string; storage_reference?: string; chunks: Array<{ locator_value: string; text: string; locator_type?: "page" | "row" }> },
) {
  const item = db
    .insert(package_items)
    .values({
      rfp_id,
      source_type: "portal_download",
      original_filename: opts.name,
      normalized_display_name: opts.name,
      captured_by: "tester",
      storage_reference: opts.storage_reference ?? `unused/${opts.name}`,
      document_type: opts.document_type,
    })
    .returning()
    .get();
  opts.chunks.forEach((c, i) =>
    db
      .insert(document_chunks)
      .values({
        package_item_id: item.package_item_id,
        rfp_id,
        ordinal: i,
        locator_type: c.locator_type ?? "page",
        locator_value: c.locator_value,
        text: c.text,
        char_count: c.text.length,
      })
      .run(),
  );
  return item.package_item_id;
}

function req(overrides: Record<string, unknown>) {
  return {
    temp_id: "R-1",
    parent_temp_id: null,
    requirement_text: "Describe your collections approach.",
    normalized_requirement: "describe your collections approach",
    category: "experience",
    kind: "question",
    mandatory_level: "mandatory",
    response_type: "narrative",
    character_limit: null,
    page_limit: null,
    evaluation_weight: null,
    source_label: null,
    citations: [],
    ...overrides,
  };
}

describe("decomposeRequirements", () => {
  it("adds nothing on a second run over the same text", async () => {
    const { db, rfp_id } = setup();
    addItem(db, rfp_id, { name: "Solicitation.pdf", document_type: "solicitation", chunks: [{ locator_value: "page 4", text: "3.2 Service requirements." }] });
    const gateway = createExtractStubGateway({
      outputs: { "AI-TASK-004": { status: "ok", failure: null, result: { requirements: [req({ temp_id: "R-1" }), req({ temp_id: "R-2", requirement_text: "Name your tooling.", normalized_requirement: "name your tooling" })], required_artifacts: [] } } },
    });
    const first = await decomposeRequirements(db, gateway, rfp_id, "c1");
    const second = await decomposeRequirements(db, gateway, rfp_id, "c2");
    expect(first.requirements_written).toBe(2);
    expect(second.requirements_written).toBe(0);
    expect(second.duplicates_dropped).toBe(2);
    expect(db.select().from(requirements).where(eq(requirements.rfp_id, rfp_id)).all()).toHaveLength(2);
  });

  it("adds nothing on a re-run that words it differently or puts the label in the text (end-to-end run)", async () => {
    const { db, rfp_id } = setup();
    addItem(db, rfp_id, { name: "Questionnaire.xlsx", document_type: "questionnaire", chunks: [{ locator_value: "row 2", text: "1.04 Describe how you protect personal information." }] });
    const first = await decomposeRequirements(
      db,
      createExtractStubGateway({ outputs: { "AI-TASK-004": { status: "ok", failure: null, result: { requirements: [req({ requirement_text: "Describe how you protect personal information.", normalized_requirement: "describe protection of personal information", source_label: "1.04" })], required_artifacts: [] } } } }),
      rfp_id,
      "c1",
    );
    const second = await decomposeRequirements(
      db,
      createExtractStubGateway({ outputs: { "AI-TASK-004": { status: "ok", failure: null, result: { requirements: [req({ requirement_text: "1.04 Describe how you protect personal information.", normalized_requirement: "explain how personal information is protected", source_label: "1.04" })], required_artifacts: [] } } } }),
      rfp_id,
      "c2",
    );
    expect(first.requirements_written).toBe(1);
    expect(second.requirements_written).toBe(0);
    expect(db.select({ t: requirements.requirement_text }).from(requirements).where(eq(requirements.rfp_id, rfp_id)).all()).toEqual([{ t: "Describe how you protect personal information." }]);
  });

  it("remaps temp ids, including parents, and keeps the model's ordering", async () => {
    const { db, rfp_id } = setup();
    const package_item_id = addItem(db, rfp_id, {
      name: "Solicitation.pdf",
      document_type: "solicitation",
      chunks: [{ locator_value: "page 4", text: "3.2 Service requirements." }],
    });
    const gateway = createExtractStubGateway({
      outputs: {
        "AI-TASK-004": {
          status: "ok",
          failure: null,
          result: {
            requirements: [
              req({ temp_id: "R-1", requirement_text: "Parent: describe your programme.", normalized_requirement: "parent describe your programme", source_label: "3.2" }),
              req({ temp_id: "R-2", parent_temp_id: "R-1", requirement_text: "Child: name the tooling.", normalized_requirement: "child name the tooling", source_label: "3.2.1" }),
            ],
            required_artifacts: [
              { name: "Signed submission form", citations: [{ source_object_type: "package_item", source_object_id: package_item_id, locator_type: "page", locator_value: "page 4", evidence_text: "Submit Appendix D signed." }] },
              { name: "Signed submission form", citations: [] }, // same artifact twice: written once
            ],
          },
        },
      },
    });

    const result = await decomposeRequirements(db, gateway, rfp_id, "c1");

    expect(result.status).toBe("ok");
    expect(result.requirements_written).toBe(2);
    const rows = db.select().from(requirements).where(eq(requirements.rfp_id, rfp_id)).orderBy(asc(requirements.ordinal)).all();
    expect(rows[0].parent_requirement_id).toBeNull();
    expect(rows[1].parent_requirement_id).toBe(rows[0].requirement_id);
    expect(rows[1].requirement_id).not.toBe("R-2");
    expect(rows.map((r) => r.ordinal)).toEqual([0, 1]);
    expect(db.select().from(required_artifacts).all()).toHaveLength(1);
    expect(db.select().from(workflow_events).all().some((e) => e.event_type === "extraction.requirements_recorded")).toBe(true);
  });

  it("de-duplicates the same requirement across overlapping page windows", async () => {
    const { db, rfp_id } = setup();
    addItem(db, rfp_id, {
      name: "Long.pdf",
      document_type: "solicitation",
      chunks: Array.from({ length: 6 }, (_, i) => ({ locator_value: `page ${i + 1}`, text: `Page ${i + 1} body.` })),
    });
    // Every window returns the same requirement, as an overlap would.
    const gateway = createExtractStubGateway({
      outputs: { "AI-TASK-004": { status: "ok", failure: null, result: { requirements: [req({ requirement_text: "Provide  audited FINANCIALS.", normalized_requirement: "Provide audited financials!" })], required_artifacts: [] } } },
    });

    const result = await decomposeRequirements(db, gateway, rfp_id, "c1", { pageWindow: 2, overlap: 1 });

    expect(result.windows).toBeGreaterThan(1);
    expect(result.requirements_written).toBe(1);
    expect(result.duplicates_dropped).toBe(result.windows - 1);
  });

  it("sets answer_slot from the sheet layout when a citation names a question row", async () => {
    const { db, rfp_id } = setup();
    const fixture = path.join(tmpDir, "questionnaire.xlsx");
    await makeXlsxFixture(fixture);
    const package_item_id = addItem(db, rfp_id, {
      name: "questionnaire.xlsx",
      document_type: "questionnaire",
      storage_reference: fixture,
      chunks: [
        { locator_value: "Questionnaire row 1", text: "A: ID | B: Question | C: Answer", locator_type: "row" },
        { locator_value: "Questionnaire row 2", text: "A: 1 | B: Describe your security program.", locator_type: "row" },
      ],
    });
    const gateway = createExtractStubGateway({
      outputs: {
        "AI-TASK-004": {
          status: "ok",
          failure: null,
          result: {
            requirements: [
              req({
                requirement_text: "Describe your security program.",
                normalized_requirement: "describe your security program",
                source_label: "Questionnaire row 2",
                citations: [{ source_object_type: "package_item", source_object_id: package_item_id, locator_type: "row", locator_value: "Questionnaire row 2", evidence_text: "Describe your security program." }],
              }),
            ],
            required_artifacts: [],
          },
        },
      },
    });

    const result = await decomposeRequirements(db, gateway, rfp_id, "c1");

    expect(result.answer_slots_set).toBe(1);
    const row = db.select().from(requirements).where(eq(requirements.rfp_id, rfp_id)).get()!;
    expect(row.answer_slot).toEqual({ sheet: "Questionnaire", cell: "C2" });
    expect(row.kind).toBe("question"); // a row with a response cell needs an answer, whatever the model called it
  });
});

describe("isNoise", () => {
  it("drops headers, footers, page numbers and title rows, and keeps real requirements", () => {
    for (const noise of ["Proprietary and Confidential  13", "Sample Reports  1 | P a g e", "Renewal Date", "Total Assigned…", "A: Response Form  | B: Response Form", "Page 3 of 41"]) {
      expect(isNoise(noise), noise).toBe(true);
    }
    for (const real of ["Describe your approach.", "Is an NDA required?", "The proponent shall carry $5M in liability cover.", "The application/solution/service supports multi-factor authentication (MFA) for all user accounts."]) {
      expect(isNoise(real), real).toBe(false);
    }
  });
});

describe("sameKey and withoutLabel", () => {
  it("treats a label in front as the same requirement, keeps a leading count", () => {
    expect(sameKey("1.01 Describe your company.")).toBe(sameKey("Describe your company"));
    expect(sameKey("4.2) The proponent must carry insurance")).toBe(sameKey("The proponent must carry insurance"));
    expect(sameKey("2. Provide references")).toBe(sameKey("Provide references"));
    expect(sameKey("3 references from municipalities")).not.toBe(sameKey("5 references from municipalities"));
  });

  it("drops the row's own label only when it stands alone", () => {
    expect(withoutLabel("1.01 Describe your company.", "1.01")).toBe("Describe your company.");
    expect(withoutLabel("1.1. Describe QA.", "1.1")).toBe("Describe QA.");
    expect(withoutLabel("1.10 Describe QA.", "1.1")).toBe("1.10 Describe QA.");
    expect(withoutLabel("1.1.2 Describe QA.", "1.1")).toBe("1.1.2 Describe QA.");
    expect(withoutLabel("Describe QA.", "1.1")).toBe("Describe QA.");
    expect(withoutLabel(null, "1.1")).toBe(null);
  });
});

describe("listItemKeys", () => {
  it("collects the list items the Word reader writes, so a short one isn't dropped as noise", () => {
    const keys = listItemKeys("[paragraph 40] - Proposed platform\n  - Migration approach\n12. Proposals should specify any expiration, if applicable.\nA plain line");
    expect(isNoise("Migration approach")).toBe(true);
    expect(keys.has(sameKey("Migration approach"))).toBe(true);
    expect(keys.has(sameKey("Proposals should specify any expiration, if applicable."))).toBe(true);
    expect(keys.has(sameKey("A plain line"))).toBe(false);
  });
});
