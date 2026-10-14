import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { openDb } from "@/lib/domain/db";
import { document_chunks, package_items, rfp_opportunities } from "@/lib/domain/schema";
import type { Db } from "@/lib/domain/db";
import { buildDocumentContext, CONTEXT_WINDOW, contextWindows } from "./context";

function setup() {
  const db = openDb(":memory:");
  const rfp = db.insert(rfp_opportunities).values({ rfp_name: "Context test", issuer_name: "Issuer" }).returning().get();
  return { db, rfp_id: rfp.rfp_id };
}

function addItem(
  db: Db,
  rfp_id: string,
  opts: { name: string; document_type: string; version_status?: "current" | "reference"; chunks: Array<{ locator_value: string; text: string; locator_type?: "page" | "row" }> },
) {
  const item = db
    .insert(package_items)
    .values({
      rfp_id,
      source_type: "portal_download",
      original_filename: opts.name,
      normalized_display_name: opts.name,
      captured_by: "tester",
      storage_reference: `unused/${opts.name}`,
      document_type: opts.document_type,
      version_status: opts.version_status ?? "current",
    })
    .returning()
    .get();
  opts.chunks.forEach((c, i) => {
    db.insert(document_chunks)
      .values({
        package_item_id: item.package_item_id,
        rfp_id,
        ordinal: i,
        locator_type: c.locator_type ?? "page",
        locator_value: c.locator_value,
        text: c.text,
        char_count: c.text.length,
      })
      .run();
  });
  return item.package_item_id;
}

describe("buildDocumentContext", () => {
  it("prefixes every chunk with its locator and indexes them", () => {
    const { db, rfp_id } = setup();
    const id = addItem(db, rfp_id, {
      name: "Solicitation.pdf",
      document_type: "solicitation",
      chunks: [
        { locator_value: "page 7", text: "Proposals are due 14 October." },
        { locator_value: "Mandatory Requirements row 12", text: "Vendor must hold $5M liability cover.", locator_type: "row" },
      ],
    });

    const context = buildDocumentContext(db, rfp_id);

    expect(context.items).toHaveLength(1);
    expect(context.items[0].untrusted.text).toContain("[page 7] Proposals are due 14 October.");
    expect(context.items[0].untrusted.text).toContain("[Mandatory Requirements row 12] Vendor must hold");
    expect(context.locator_index.get(id)!.map((l) => l.locator_value)).toEqual(["page 7", "Mandatory Requirements row 12"]);
    expect(context.documents[0].source_object_id).toBe(id);
    expect(context.documents[0].source_object_type).toBe("package_item");
  });

  it("stays under maxChars, trims the prior-response item first and reports reference items it left out", () => {
    const { db, rfp_id } = setup();
    const long = (label: string) => Array.from({ length: 20 }, (_, i) => ({ locator_value: `page ${i + 1}`, text: `${label} `.repeat(100) }));
    addItem(db, rfp_id, { name: "Questionnaire.xlsx", document_type: "questionnaire", chunks: long("question") });
    addItem(db, rfp_id, { name: "Prior response.pdf", document_type: "tsi_prior_response", chunks: long("prior") });
    addItem(db, rfp_id, { name: "Old response.pdf", document_type: "tsi_prior_response", version_status: "reference", chunks: long("old") });

    const context = buildDocumentContext(db, rfp_id, { maxChars: 3_000 });

    expect(context.total_chars).toBeLessThanOrEqual(3_000);
    // Questionnaire is highest priority, so it keeps its chunks; the prior response is cut.
    expect(context.items[0].display_name).toBe("Questionnaire.xlsx");
    expect(context.trimmed).toContain("Prior response.pdf");
    expect(context.excluded_reference).toEqual(["Old response.pdf"]);
  });
});

describe("buildDocumentContext with a revised addendum", () => {
  it("reads only the newest copy of a file a later one replaced", () => {
    const { db, rfp_id } = setup();
    const first = addItem(db, rfp_id, { name: "Addendum 1.pdf", document_type: "addendum", chunks: [{ locator_value: "page 1", text: "Proposals are due 1 October." }] });
    const second = addItem(db, rfp_id, { name: "Addendum 1.pdf", document_type: "addendum", chunks: [{ locator_value: "page 1", text: "Proposals are due 15 October." }] });
    db.update(package_items).set({ supersedes_package_item_id: first }).where(eq(package_items.package_item_id, second)).run();

    const context = buildDocumentContext(db, rfp_id);

    expect(context.items.map((i) => i.package_item_id)).toEqual([second]);
    expect(context.excluded_superseded).toEqual(["Addendum 1.pdf"]);
    expect(context.items[0].untrusted.text).toContain("15 October");
  });
});

describe("contextWindows", () => {
  it("windows a long paged item with the overlap and covers every page", () => {
    const { db, rfp_id } = setup();
    addItem(db, rfp_id, {
      name: "Additional Documents.pdf",
      document_type: "solicitation",
      chunks: Array.from({ length: 100 }, (_, i) => ({ locator_value: `page ${i + 1}`, text: `Body of page ${i + 1}.` })),
    });
    const context = buildDocumentContext(db, rfp_id);

    const windows = contextWindows(context.items[0], { pageWindow: 40, overlap: 2 });

    expect(windows.length).toBe(3);
    expect(windows[0].locators[0].locator_value).toBe("page 1");
    expect(windows[1].locators[0].locator_value).toBe("page 39"); // overlap of 2
    expect(windows.at(-1)!.locators.at(-1)!.locator_value).toBe("page 100");
    expect(windows[0].untrusted.text).toContain("[page 1] Body of page 1.");
  });
});

describe("CONTEXT_WINDOW", () => {
  it("pins the window sizes the extraction evals were scored on", () => {
    expect(CONTEXT_WINDOW).toEqual({ pages: 40, rows: 150, overlap: 2, maxChars: 60_000 });
  });
});
