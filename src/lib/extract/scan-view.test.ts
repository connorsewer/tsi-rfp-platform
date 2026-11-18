import { describe, expect, it, onTestFinished, vi } from "vitest";

/** D-521: the holds on drafting are off by default; these tests turn them back on. */
const holdsOn = () => {
  vi.stubEnv("LIST_HOLD", "on");
  onTestFinished(() => {
    vi.unstubAllEnvs();
  });
};
import { openDb, type Db } from "@/lib/domain/db";
import { document_passages, document_reads, draft_gate_exempt, package_items, requirement_reads, requirements, rfp_opportunities } from "@/lib/domain/schema";
import { recordEvent } from "@/lib/domain/events";
import { bandLine, bandOf, doubtTip, isNumberToken } from "@/lib/ingest/passages/scan-bands";
import { scanSummary } from "@/lib/ingest/passages/scan-bands";
import { holdsByRow } from "./list-gate";
import { requirementsView } from "./requirements-view";
import { confirmWords } from "./text-check";

const NIKKI = "nikki.parker";

/** One file of three rows: a doubtful scanned price, a clear scanned line, a typed line; pages 2 and 3 are scans, page 3 not read. */
function setup(opts: { scanned?: boolean } = {}) {
  const db: Db = openDb(":memory:");
  const rfp_id = db.insert(rfp_opportunities).values({ rfp_name: "Scan", issuer_name: "Buyer", lifecycle_state: "planning" }).returning().get().rfp_id;
  const file = db.insert(package_items).values({ rfp_id, source_type: "manual_upload", original_filename: "Scan.pdf", normalized_display_name: "Scan.pdf", captured_by: NIKKI, storage_reference: "unused/Scan.pdf", mime_type: "application/pdf" }).returning().get().package_item_id;
  const style = [
    { ocr: { source: "picture" as const, confidence: 62, doubtful: [{ word: "$10,000.", conf: 62 }], digit_tokens: 1 } },
    { ocr: { source: "picture" as const, confidence: 94, doubtful: [], digit_tokens: 0 } },
    {},
  ];
  const texts = ["Price: $10,000.", "Describe your approach.", "A typed line."];
  const rows = texts.map((text, i) => {
    const passage_id = `${file}-p${i}`;
    db.insert(document_passages).values({ passage_id, package_item_id: file, rfp_id, ordinal: i, shape: "list_item", text, label: null, page: i + 1, locator: `page ${i + 1}`, anchor: [], style: style[i], char_count: text.length }).run();
    return db.insert(requirements).values({ rfp_id, ordinal: i, requirement_text: text, normalized_requirement: text, category: "experience", kind: "question", source_reference_ids: [], passage_ids: [passage_id] }).returning().get().requirement_id;
  });
  db.insert(requirement_reads).values({ rfp_id, package_item_id: file, correlation_id: "c", passage_count: 3, accounted: 3, complete: true }).run();
  db.insert(document_reads).values({ package_item_id: file, rfp_id, status: "read", reader: "pdfjs-layout@1", source_chars: 10, passage_chars: 10, passage_count: 3, page_count: 40, pages_read: 40 }).run();
  if (opts.scanned !== false) recordEvent(db, {
    rfp_id,
    event_type: "package_item.scan_read",
    actor_type: "system",
    actor_id: "t",
    correlation_id: "s",
    related_object_type: "package_item",
    related_object_id: file,
    metadata: { scans: { picture: [1, 2], layer: [], pending: [], not_read: [{ page: 3, why: "unreadable" }], confidence: 78, engine: "t" } },
  });
  return { db, rfp_id, file, rows };
}

describe("what Requirements shows of scanned pages (parsing step 4, PR 2)", () => {
  it("gives a scanned row its reading, its doubtful words and whether its words wait, and a typed row nothing", () => {
    const { db, rfp_id, rows } = setup();
    const view = requirementsView(db, rfp_id);
    const by = new Map(view.rows.map((r) => [r.id, r] as const));
    expect(by.get(rows[0])!.scan).toEqual({ source: "picture", confidence: 62, doubtful: [{ word: "$10,000.", conf: 62 }], open: true });
    expect(by.get(rows[1])!.scan).toMatchObject({ confidence: 94, doubtful: [], open: true });
    expect(by.get(rows[2])!.scan).toBeNull();
  });

  it("closes a row's words once a person checks them, and keeps the other open", () => {
    const { db, rfp_id, rows } = setup();
    expect(confirmWords(db, { rfp_id, requirement_ids: [rows[0]], actor_id: NIKKI })).toMatchObject({ ok: true });
    const by = new Map(requirementsView(db, rfp_id).rows.map((r) => [r.id, r] as const));
    expect(by.get(rows[0])!.scan!.open).toBe(false);
    expect(by.get(rows[1])!.scan!.open).toBe(true);
  });

  it("summarizes the file's scanned pages: counts, the band, doubtful pages, pages not read with why, rows waiting", () => {
    const { db, rfp_id, file } = setup();
    const read = requirementsView(db, rfp_id).reads.find((r) => r.package_item_id === file)!;
    expect(read.scan).toEqual({ pictures: 2, layers: 0, pages: 40, pending: 0, reading: false, confidence: 78, doubtful_pages: [1], not_read: [{ page: 3, why: "too faint to read" }], words_open: 2 });
  });

  it("gives a file whose read found no scanned pages no scan line", () => {
    const { db, rfp_id } = setup({ scanned: false });
    expect(requirementsView(db, rfp_id).reads[0].scan).toBeNull();
  });

  it("tells the Draft hold apart: scanned rows wait on their words, a typed row on its file's list, and an exempt RFP's typed row on nothing", () => {
    holdsOn(); // D-521: the hold, with its switch turned back
    const { db, rfp_id, rows } = setup();
    const holds = holdsByRow(db, rfp_id);
    // A scanned row in a file whose list also waits holds on both: checking the words alone doesn't free it (D-200).
    expect(holds.get(rows[0])).toEqual({ file: "Scan.pdf", words: true, list: true });
    expect(holds.get(rows[2])).toEqual({ file: "Scan.pdf", words: false, list: true });
    db.insert(draft_gate_exempt).values({ rfp_id, lifecycle_state: "drafting" }).run();
    const exempt = holdsByRow(db, rfp_id);
    expect(exempt.get(rows[0])).toEqual({ file: "Scan.pdf", words: true, list: false });
    expect(exempt.has(rows[2])).toBe(false);
  });
});

describe("how a scanned reading is told (design C1, C2)", () => {
  it("uses three bands with the number after the words, and never says sure", () => {
    expect([bandOf(94), bandOf(90), bandOf(89), bandOf(70), bandOf(69)]).toEqual(["clear", "clear", "some_doubt", "some_doubt", "doubtful"]);
    expect(bandLine(94)).toBe("read clearly (94%)");
    expect(bandLine(78)).toBe("some doubt (78%)");
    expect(bandLine(61)).toBe("doubtful (61%)");
    expect(doubtTip("$10,000", 62)).toBe("Read as “$10,000”, doubtful (62%)");
    expect(bandLine(50)).not.toMatch(/sure/);
  });

  it("highlights every token holding a digit, a dollar sign or a percent sign", () => {
    expect(["$10,000", "5%", "2024", "Section", "A-1"].map(isNumberToken)).toEqual([true, true, true, false, true]);
  });
});

describe("the one line a file's scanned pages come to", () => {
  const base = { pictures: 0, layers: 0, pending: 0, not_read: [], pages: 40, confidence: null, doubtful_pages: [] };
  it("names the scans, the band and the doubtful pages, and the pages that kept their own text", () => {
    expect(scanSummary({ ...base, pictures: 5, layers: 1, confidence: 78, doubtful_pages: [1] })).toBe("6 of 40 pages are scans, read from the picture, some doubt (78%), 1 page doubtful; 1 page kept the scan\u2019s own text");
  });
  it("has a short form for a narrow cell: the count, and the band when any page was read from the picture", () => {
    expect(scanSummary({ ...base, pictures: 5, layers: 1, confidence: 78, doubtful_pages: [1] }, "short")).toBe("6 of 40 pages are scans, some doubt (78%)");
    expect(scanSummary({ ...base, layers: 2 }, "short")).toBe("2 of 40 pages are scans");
    expect(scanSummary({ ...base, pages: null, pictures: 1, confidence: 94 }, "short")).toBe("1 page is a scan, read clearly (94%)");
  });
  it("says one scanned page in the singular, the way a partly scanned file reads", () => {
    expect(scanSummary({ ...base, pages: 2, layers: 1 }, "short")).toBe("1 of 2 pages is a scan");
    expect(scanSummary({ ...base, pages: 2, layers: 1 })).toBe("1 of 2 pages is a scan, 1 page kept the scan\u2019s own text");
  });
  it("says a lone page is a scan when the file's page count isn't known", () => {
    expect(scanSummary({ ...base, pages: null, pictures: 1, confidence: 94 })).toBe("1 page is a scan, read from the picture, read clearly (94%)");
  });
});
