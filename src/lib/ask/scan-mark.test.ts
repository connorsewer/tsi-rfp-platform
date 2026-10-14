import { describe, expect, it } from "vitest";
import type { Principal } from "@/lib/actions/principal";
import { openDb, type Db } from "@/lib/domain/db";
import { recordEvent } from "@/lib/domain/events";
import * as S from "@/lib/domain/schema";
import { confirmWords } from "@/lib/extract/text-check";
import type { PassageStyle } from "@/lib/ingest/passages/types";
import { chunkPage, rowScanMark, scannedPages, UNCHECKED_SCAN, uncheckedScans } from "./scan-mark";
import { askTools } from "./tools";
import { readView } from "./views";
import { packageView } from "./views/package";
import { requirementsPageView } from "./views/requirements";

// D-197: wherever Ask reads words off a scanned page, it reads that they were, how clearly, and whether a person has checked them.

const W1: Principal = { person_id: "p-w1", actor_id: "wendy.one", role: "writer", via: "ask", correlation_id: "ask.wendy.one.t" };
const NIKKI = "nikki.parker";
const run = (t: unknown, input: unknown) => (t as { execute: (i: unknown, o: unknown) => Promise<unknown> }).execute(input, { toolCallId: "c", messages: [], context: {} });

const picture = (confidence: number, doubtful: Array<{ word: string; conf: number }> = []): PassageStyle => ({ ocr: { source: "picture", confidence, doubtful, digit_tokens: 1 } });
const LAYER: PassageStyle = { ocr: { source: "layer", confidence: null, doubtful: [], digit_tokens: 0 } };

/**
 * An addendum of four pages: page 1 typed, page 2 read off its picture (two passages, 90% and 60%,
 * the shorter one doubtful), page 3 the scan's own hidden text, and page 4 a scan the length of two pages' passage.
 * One question per passage, as the requirements read leaves them.
 */
function addendum(db: Db) {
  const rfp_id = db.insert(S.rfp_opportunities).values({ rfp_name: "Harbor", issuer_name: "Harbor County", lifecycle_state: "drafting" }).returning().get().rfp_id;
  const file = db
    .insert(S.package_items)
    .values({ rfp_id, source_type: "addendum", original_filename: "Addendum 2.pdf", normalized_display_name: "Addendum 2", captured_by: NIKKI, storage_reference: "x", text_extracted_at: "2026-10-01T00:00:00Z" })
    .returning()
    .get().package_item_id;
  const pages = ["The typed page.", "Bid bond: $25,000. Insurance: $1,000,000.", "Questions close October 9.", "Pricing in Exhibit C."];
  pages.forEach((text, i) => db.insert(S.document_chunks).values({ package_item_id: file, rfp_id, ordinal: i, locator_type: "page", locator_value: `page ${i + 1}`, text, char_count: text.length }).run());
  const passages: Array<{ text: string; page: number; page_end?: number; style: PassageStyle }> = [
    { text: "The typed page.", page: 1, style: {} },
    { text: "Bid bond: $25,000.", page: 2, style: picture(90) },
    { text: "Insurance: $1,000,000.", page: 2, style: picture(60, [{ word: "$1,000,000.", conf: 52 }]) },
    { text: "Questions close October 9.", page: 3, style: LAYER },
    { text: "Pricing in Exhibit C.", page: 4, page_end: 4, style: picture(94) },
  ];
  const rows = passages.map((p, i) => {
    const passage_id = `${file}-p${i}`;
    db.insert(S.document_passages)
      .values({ passage_id, package_item_id: file, rfp_id, ordinal: i, shape: "list_item", text: p.text, label: null, page: p.page, page_end: p.page_end ?? null, locator: `page ${p.page}`, anchor: [], style: p.style, char_count: p.text.length })
      .run();
    return db.insert(S.requirements).values({ rfp_id, ordinal: i, requirement_text: p.text, normalized_requirement: p.text, category: "pricing", kind: "question", source_reference_ids: [], passage_ids: [passage_id] }).returning().get().requirement_id;
  });
  db.insert(S.requirement_reads).values({ rfp_id, package_item_id: file, correlation_id: "c", passage_count: passages.length, accounted: passages.length, complete: true }).run();
  db.insert(S.document_reads).values({ package_item_id: file, rfp_id, status: "read", reader: "pdfjs-layout@1", source_chars: 10, passage_chars: 10, passage_count: passages.length, page_count: 4, pages_read: 4 }).run();
  recordEvent(db, {
    rfp_id, event_type: "package_item.scan_read", actor_type: "system", actor_id: "t", correlation_id: "s", related_object_type: "package_item", related_object_id: file,
    metadata: { scans: { picture: [2, 4], layer: [3], pending: [], not_read: [], confidence: 80, engine: "t" } },
  });
  return { rfp_id, file, rows };
}

describe("the scan mark", () => {
  it("marks each scanned page as its passages were read, by their length, and no typed page", () => {
    const db = openDb(":memory:");
    const { file } = addendum(db);
    const pages = scannedPages(db, file);
    // Page 2: (90 × 18 + 60 × 22) / 40 = 73.5, so some doubt, rounded as the Requirements screen rounds it.
    expect([...pages.entries()].sort(([a], [b]) => a - b)).toEqual([
      [2, "Read from a scan, some doubt (74%)"],
      [3, "Read from a scan's own hidden text"],
      [4, "Read from a scan, read clearly (94%)"],
    ]);
    expect(chunkPage("page", "page 12")).toBe(12);
    expect(chunkPage("page", "3")).toBe(3);
    expect(chunkPage("paragraph", "paragraph 2")).toBeNull();
  });

  it("says whether a person has checked a row's words against the page", () => {
    expect(rowScanMark({ source: "picture", confidence: 61, open: true })).toBe("Read from a scan, doubtful (61%); no one has checked its words against the page yet");
    expect(rowScanMark({ source: "layer", confidence: null, open: false })).toBe("Read from a scan's own hidden text; a person checked its words against the page");
  });

  it("finds the rows still waiting on a person's check, across RFPs, and none once checked", () => {
    const db = openDb(":memory:");
    const a = addendum(db);
    const b = addendum(db);
    expect([...uncheckedScans(db, [a.rows[0], a.rows[1], b.rows[2]])].sort()).toEqual([a.rows[1], b.rows[2]].sort());
    confirmWords(db, { rfp_id: a.rfp_id, requirement_ids: [a.rows[1]], actor_id: NIKKI });
    expect([...uncheckedScans(db, [a.rows[0], a.rows[1], b.rows[2]])]).toEqual([b.rows[2]]);
    expect(uncheckedScans(db, []).size).toBe(0);
  });

  it("rides on file_read's scanned lines and search's unchecked rows", async () => {
    const db = openDb(":memory:");
    const { file, rows } = addendum(db);
    const tools = askTools({ db, principal: W1, turn_id: "ask.wendy.one.t", views: [packageView, requirementsPageView] });
    const read = (await run(tools.file_read, { file_id: file })) as { lines: Array<{ line: number; scan?: string }> };
    expect(read.lines.map((l) => [l.line, l.scan])).toEqual([
      [1, undefined],
      [2, "Read from a scan, some doubt (74%)"],
      [3, "Read from a scan's own hidden text"],
      [4, "Read from a scan, read clearly (94%)"],
    ]);
    expect(read.lines[0]).not.toHaveProperty("scan");

    const found = (await run(tools.app_search, { query: "bond" })) as { questions: Array<{ id: string; scan?: string }> };
    expect(found.questions).toEqual([expect.objectContaining({ id: rows[1], scan: UNCHECKED_SCAN })]);
    confirmWords(db, { rfp_id: (db.select().from(S.requirements).all().find((r) => r.requirement_id === rows[1]))!.rfp_id, requirement_ids: [rows[1]], actor_id: NIKKI });
    const again = (await run(tools.app_search, { query: "bond" })) as { questions: Array<{ id: string; scan?: string }> };
    expect(again.questions[0]).not.toHaveProperty("scan");
    const typed = (await run(tools.app_search, { query: "typed" })) as { questions: Array<{ id: string }> };
    expect(typed.questions[0]).not.toHaveProperty("scan");
  });

  it("rides on the Files and checks line of a file read from a scan, as the page words it, and on no typed file", async () => {
    const db = openDb(":memory:");
    const { rfp_id, file } = addendum(db);
    const typed = db.insert(S.package_items).values({ rfp_id, source_type: "portal_download", original_filename: "RFP.pdf", normalized_display_name: "RFP", captured_by: NIKKI, storage_reference: "y" }).returning().get().package_item_id;
    const read = (await readView(db, W1, `/rfps/${rfp_id}/package`, [packageView])) as { ok: true; data: { files: Array<{ id: string; scan?: string }> } };
    const lines = new Map(read.data.files.map((f) => [f.id, f.scan]));
    expect(lines.get(file)).toBe("3 of 4 pages are scans, read from the picture, some doubt (80%), 1 page doubtful; 1 page kept the scan’s own text");
    expect(read.data.files.find((f) => f.id === typed)).not.toHaveProperty("scan");
  });

  it("rides on the Requirements rows read from a scan, with the doubted words on the open row", async () => {
    const db = openDb(":memory:");
    const { rfp_id, rows } = addendum(db);
    const read = (await readView(db, W1, `/rfps/${rfp_id}/requirements?req=${rows[2]}`, [requirementsPageView])) as { ok: true; data: { rows: Array<{ id: string; scan?: string }>; open: { scan?: string; doubted?: unknown[] } } };
    const marks = new Map(read.data.rows.map((r) => [r.id, r.scan]));
    expect(marks.get(rows[0])).toBeUndefined();
    expect(marks.get(rows[1])).toBe("Read from a scan, read clearly (90%); no one has checked its words against the page yet");
    expect(marks.get(rows[3])).toBe("Read from a scan's own hidden text; no one has checked its words against the page yet");
    expect(read.data.open.scan).toBe("Read from a scan, doubtful (60%); no one has checked its words against the page yet");
    expect(read.data.open.doubted).toEqual([{ untrusted: true, source: "buyer_file", text: "$1,000,000." }]);
  });
});
