import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import { document_chunks, document_passages, package_items, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { extractText } from "../extract-text";
import { passageCoverage, passagesOf, readPassages } from "./store";
import type { LayoutReader, PassageRead } from "./types";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "passages-store-"));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

function setup(text: string, mime = "text/plain") {
  const db = openDb(":memory:");
  const rfp = db.insert(rfp_opportunities).values({ rfp_name: "Passages", issuer_name: "Issuer" }).returning().get();
  const file = path.join(dir, `${rfp.rfp_id}.txt`);
  fs.writeFileSync(file, text);
  const item = db
    .insert(package_items)
    .values({ rfp_id: rfp.rfp_id, source_type: "manual_upload", original_filename: "notice.txt", normalized_display_name: "Notice", captured_by: "t.one", storage_reference: file, mime_type: mime })
    .returning()
    .get();
  return { db, rfp, item };
}

const NOTICE = "NOTICE\n\n1. Submit by Friday.\n2. Include pricing.\n";

describe("readPassages", () => {
  it("stores the file's passages in order with the coverage count, and keeps their ids when read again", async () => {
    const { db, rfp, item } = setup(NOTICE);
    const cov = await readPassages(db, item.package_item_id);
    expect(cov).toMatchObject({ status: "read", reader: "text-lines@1", passage_count: 3, complete: true });
    expect(cov.passage_chars).toBe(cov.source_chars);
    const first = passagesOf(db, item.package_item_id);
    expect(first.map((p) => [p.ordinal, p.label, p.text])).toEqual([
      [0, null, "NOTICE"],
      [1, "1", "1. Submit by Friday."],
      [2, "2", "2. Include pricing."],
    ]);
    await readPassages(db, item.package_item_id);
    expect(passagesOf(db, item.package_item_id).map((p) => p.passage_id)).toEqual(first.map((p) => p.passage_id));
    expect(passageCoverage(db, rfp.rfp_id)).toEqual([cov]);
  });

  it("gives repeated words their own ids", async () => {
    const { db, item } = setup("Describe your approach.\n\nDescribe your approach.\n");
    await readPassages(db, item.package_item_id);
    const ids = passagesOf(db, item.package_item_id).map((p) => p.passage_id);
    expect(new Set(ids).size).toBe(2);
  });

  it("records a reader that stops as a failed read, with its reason, without throwing", async () => {
    const { db, item } = setup(NOTICE);
    await readPassages(db, item.package_item_id);
    const broken: LayoutReader = { name: "broken@1", read: () => Promise.reject(new Error("This PDF took too long to read.")) };
    const cov = await readPassages(db, item.package_item_id, { reader: broken });
    expect(cov).toMatchObject({ status: "failed", reader: "broken@1", message: "This PDF took too long to read.", passage_count: 0, source_chars: 0, complete: false });
    expect(passagesOf(db, item.package_item_id)).toEqual([]);
  });

  it("says a read is short when its passages hold fewer characters than the file gave", async () => {
    const { db, item } = setup(NOTICE);
    const lossy: LayoutReader = {
      name: "lossy@1",
      read: async (): Promise<PassageRead> => ({
        reader: "lossy@1",
        passages: [{ shape: "paragraph", text: "NOTICE", label: null, body_start: 0, page: null, page_end: null, locator: "line 1", anchor: [{ line: 1 }], style: {}, chars: 6 }],
        source_chars: 40,
        page_count: null,
        pages_read: null,
        pages_without_text: 0,
        capped: false,
      }),
    };
    expect(await readPassages(db, item.package_item_id, { reader: lossy })).toMatchObject({ status: "read", complete: false, passage_chars: 6, source_chars: 40 });
  });

  it("says when no reader takes a file's type", async () => {
    const { db, item } = setup("x", "image/png");
    expect(await readPassages(db, item.package_item_id)).toMatchObject({ status: "unsupported", complete: false });
  });
});

describe("extractText", () => {
  it("still writes the page text extraction reads, and cuts passages beside it", async () => {
    const { db, item } = setup(NOTICE);
    const r = await extractText(db, item.package_item_id, { correlation_id: "c1" });
    expect(r.chunk_count).toBeGreaterThan(0);
    expect(db.select().from(document_chunks).where(eq(document_chunks.package_item_id, item.package_item_id)).all()).toHaveLength(r.chunk_count);
    expect(r.passages).toMatchObject({ status: "read", passage_count: 3, complete: true });
    expect(db.select().from(document_passages).where(eq(document_passages.package_item_id, item.package_item_id)).all()).toHaveLength(3);
    const event = db.select().from(workflow_events).where(eq(workflow_events.event_type, "package_item.text_extracted")).get()!;
    expect(event.metadata).toMatchObject({ passages: { status: "read", count: 3, complete: true } });
  });
});
