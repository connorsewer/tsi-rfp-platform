import { describe, expect, it } from "vitest";
import { inOutline, MARK_RUN_BASE, markerPictures, markerRuns, readsAsNumber, type Box } from "./marker-pictures";
import { OCR_LIMITS, type OcrWord } from "./ocr";
import { regionCrop } from "./region-crop.mjs";
import { readLine } from "./ocr-job";
import { passagesFromPdfRuns, type PdfPageRuns, type PdfRun } from "./pdf-layout";
import { openDb } from "@/lib/domain/db";
import { rfp_opportunities, type document_reads } from "@/lib/domain/schema";
import { recordEvent } from "@/lib/export/paths";
import { coverageOf, scansOf, type FileCoverage } from "./store";
import { emptyScans } from "./types";

/**
 * D-351, Joana's State of Minnesota: page 10 draws "1." "2." "3." in front of the Phase headings as small
 * pictures, at these places (from the file), so the text has no number there and the headings had none.
 */
const run = (i: number, str: string, x: number, y: number, bold: boolean, w = str.length * 5): PdfRun => ({ i, str, font: bold ? "Calibri-Bold" : "Calibri", bold, size: 10.98, x, y, w, upright: true });
const page10 = (): PdfPageRuns => ({
  page: 10,
  width: 612,
  height: 792,
  runs: [
    run(0, "SECTION 5 – EVALUATION PROCEDURE AND CRITERIA", 184.8, 727.6, true),
    run(1, "Phase 1 – Responsiveness and Pass/Fail Requirements", 53.88, 624.66, true, 247.1),
    run(2, "The purpose of this phase is to determine if each response complies with mandatory requirements.", 36, 610.2, false, 480),
    run(3, "Phase 2 - Evaluate Responses", 53.94, 452.76, true, 133.4),
    run(4, "Only those responses found to have met Phase 1 criteria will be considered in Phase 2.", 36, 439.2, false, 384.3),
  ],
  signals: {
    text_ops: 5,
    invisible_ops: 0,
    images: 3,
    image_cover: 0.001,
    pictures: [
      [36.4, 624.2, 44.1, 631.6],
      [36.1, 452.3, 44.1, 459.8],
      // A picture inside a paragraph's line (a logo, a box): not in front of a line, so never read.
      [200, 609, 208, 617],
    ],
  },
});

const word = (text: string, [x0, y0, x1, y1]: Box, conf = 96): OcrWord => ({ text, conf, x0, y0, x1, y1, line: 1, line_base: y0, line_size: y1 - y0 });

describe("list numbers drawn as pictures (D-351)", () => {
  it("finds the small pictures in front of a line, and not one under a line's words", () => {
    const marks = markerPictures(page10());
    expect(marks.map((m) => [m.box, m.run.str])).toEqual([
      [[36.4, 624.2, 44.1, 631.6], "Phase 1 – Responsiveness and Pass/Fail Requirements"],
      [[36.1, 452.3, 44.1, 459.8], "Phase 2 - Evaluate Responses"],
    ]);
  });

  it("gives each heading the number read off its picture, and the heading stays a bold heading", () => {
    const p = page10();
    const marks = markerPictures(p);
    const runs = markerRuns(marks, { page: 10, confidence: 96, words: [word("1.", marks[0].box), word("2.", marks[1].box)] });
    expect(runs.map((r) => [r.i, r.str, r.bold])).toEqual([
      [MARK_RUN_BASE, "1.", true],
      [MARK_RUN_BASE + 1, "2.", true],
    ]);
    const passages = passagesFromPdfRuns([{ ...p, runs: [...p.runs, ...runs] }]);
    const headings = passages.filter((x) => x.shape === "heading").map((x) => [x.label, x.text]);
    expect(headings).toContainEqual(["1", "1. Phase 1 – Responsiveness and Pass/Fail Requirements"]);
    expect(headings).toContainEqual(["2", "2. Phase 2 - Evaluate Responses"]);
  });

  it("keeps only a number it is sure of, with its mark: never a bare digit, a bullet, two words or a doubtful read", () => {
    const marks = markerPictures(page10());
    const read = (text: string, conf = 96) => markerRuns(marks.slice(0, 1), { page: 10, confidence: conf, words: [word(text, marks[0].box, conf)] }).map((r) => r.str);
    expect(read("2.")).toEqual(["2."]);
    expect(read("B)")).toEqual(["B)"]);
    expect(read("4.1")).toEqual(["4.1"]);
    expect(read("2")).toEqual([]);
    expect(read("•")).toEqual([]);
    expect(read("0", 99)).toEqual([]);
    expect(read("2.", 60)).toEqual([]);
    expect(markerRuns(marks.slice(0, 1), undefined)).toEqual([]);
    expect(readsAsNumber("12.")).toBe(true);
    expect(readsAsNumber("51")).toBe(false);
  });

  it("drops a dotted number that cannot follow the one before it, as the engine reads 5.1.1 without its dots", () => {
    const r = (str: string) => run(0, str, 36, 0, false);
    const kept = inOutline(["5.", "51.1", "51.2", "5.2", "521", "5.2.2", "23.", "23.1", "23.1.1", "23.15", "23.2", "24.", "A."].map(r)).map((x) => x.str);
    expect(kept).toEqual(["5.", "5.2", "5.2.2", "23.", "23.1", "23.1.1", "23.2", "24.", "A."]);
  });

  it("says how many numbers it read in the job's line", () => {
    const cov = { scans: { ...emptyScans(), marks: [10, 11], marks_read: 5 } } as unknown as FileCoverage;
    expect(readLine(cov)).toBe("Read 5 list numbers that the file shows as pictures.");
    const both = { scans: { ...emptyScans(), picture: [2], confidence: 95, marks: [10], marks_read: 1 } } as unknown as FileCoverage;
    expect(readLine(both)).toMatch(/^Read 1 scanned page \(.+\); read 1 list number that the file shows as a picture\.$/);
    const none = { scans: { ...emptyScans(), marks: [10], marks_read: 0 } } as unknown as FileCoverage;
    expect(readLine(none)).toBe("Could not read the list numbers that the file shows as pictures.");
  });

  it("reads a report saved before D-351, with no numbers fields, as it read then: whole, with nothing waiting", () => {
    const db = openDb(":memory:");
    const rfp_id = db.insert(rfp_opportunities).values({ rfp_name: "Old RFP", issuer_name: "Buyer", lifecycle_state: "planning" }).returning().get().rfp_id;
    recordEvent(db, { rfp_id, event_type: "package_item.scan_read", actor_type: "system", actor_id: "signet", correlation_id: "c", related_object_type: "package_item", related_object_id: "file-1", metadata: { scans: { picture: [2], layer: [], pending: [], not_read: [], confidence: 91, engine: "tesseract" } } });
    const scans = scansOf(db, ["file-1"]).get("file-1")!;
    expect(scans.marks).toBeUndefined();
    const row = { package_item_id: "file-1", status: "read", reader: "pdfjs-layout@2", message: null, passage_count: 4, source_chars: 100, passage_chars: 100, page_count: 2, pages_read: 2, pages_without_text: 0, capped: false } as unknown as typeof document_reads.$inferSelect;
    expect(coverageOf(row, scans).complete).toBe(true);
    expect(readLine({ scans } as FileCoverage)).toMatch(/^Read 1 scanned page \(.+\)\.$/);
    expect(coverageOf(row, { ...scans, marks_pending: [3] }).complete).toBe(false);
  });
  it("draws only the box on a large sheet, never the whole page: a 36 by 48 inch drawing stays far under the pixel cap", () => {
    const scale = 400 / 72;
    const [w, h] = [36 * 72, 48 * 72];
    const viewport = { width: w * scale, height: h * scale, convertToViewportPoint: (x: number, y: number) => [x * scale, (h - y) * scale] };
    const crop = regionCrop(viewport, [36.4, 624.2, 44.1, 631.6], OCR_LIMITS.maxPixels)!;
    expect(crop.width * crop.height).toBeLessThan(10_000);
    expect(w * h * scale * scale).toBeGreaterThan(OCR_LIMITS.maxPixels);
    // A box that would need more than the cap is not drawn at all.
    expect(regionCrop(viewport, [0, 0, w, h], OCR_LIMITS.maxPixels)).toBeNull();
  });
});
