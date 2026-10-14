import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pdfReader } from "@/lib/ingest/passages/pdf";
import { buildPdf, renderPdfPage, SCAN_PROFILE, UNREADABLE_PROFILE, type FixturePage } from "@/lib/ingest/passages/scan-fixtures";
import type { PassageRead } from "@/lib/ingest/passages/types";

/**
 * Parsing step 4's eval: scanned pages made, deterministically, from a PDF whose words we already trust
 * (the FAU ITN's text layer is the answer key), then read back with the app's own reader and engine. No model
 * is called and nothing is paid: it needs only the engine's own files, about 30 seconds in all.
 *
 * What it scores (floors in `evals/floors.json`, `scans`):
 * - detection: every planted scan is found, and no page of a real or planted text PDF is (zero false alarms);
 * - word match: the share of the buyer's words (the key's, lower-cased, punctuation off) the scan's read has;
 * - label match: the share of the buyer's own numbers ("1.1", "17") the read recovers on the same page;
 * - coverage: every character the engine took is in a passage;
 * - marked: every passage from a scanned page says so (its rows then wait for a person's check);
 * - unreadable: a page too blurred to read comes back named, not as invented words.
 */
export const FAU_PDF = "evals/passages/fau-itn-0008/FAU 2027-ITN-0008-AK.pdf";
/** The pages made into a scan: the project details, the conditions, and the numbered list across the page break. */
export const SCAN_PAGES = [3, 4, 5, 6, 7, 8];

export interface ScanScore {
  /** Scanned pages the eval planted, and the share found. */
  planted: number;
  detection: number;
  /** Pages of text PDFs wrongly flagged. */
  false_alarms: number;
  word_match: number;
  label_match: number;
  coverage: number;
  marked: number;
  /** The planted blurred page came back named "unreadable" (1) or not (0). */
  unreadable_named: number;
  /** The engine's mean sureness over the scanned pages. */
  confidence: number;
  seconds: number;
}

const tokens = (s: string) => s.toLowerCase().split(/\s+/).map((t) => t.replace(/[^a-z0-9]/g, "")).filter(Boolean);

function recall(key: string[], got: string[]): number {
  const have = new Map<string, number>();
  for (const t of got) have.set(t, (have.get(t) ?? 0) + 1);
  let hit = 0;
  for (const t of key) {
    if ((have.get(t) ?? 0) <= 0) continue;
    hit++;
    have.set(t, have.get(t)! - 1);
  }
  return key.length ? hit / key.length : 1;
}

const flagged = (r: PassageRead) => (r.scans ? r.scans.pending.length + r.scans.layer.length + r.scans.not_read.length : 0);
const LONG = "The Contractor shall provide comprehensive services as described in this invitation to negotiate and shall maintain all records for the term of the agreement. ";

/** Text PDFs the detector must leave alone besides the FAU itself: short pages, a pricing table, a small logo, a blank page. */
function textPdfs(dir: string): string[] {
  const logo = { jpeg: Buffer.from("/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=", "base64"), width: 1, height: 1 };
  const pricing = "Item 1 $12,400.00 | 2 $3,150.00 | 3 $98,000.00 | 4 100% | 5 15.5% | 6 $7.25/hr | 7 10,000 units @ $0.35 | 8 $1,250.00 | 9 22% ";
  const sets: FixturePage[][] = [
    [{ text: { str: "Page 3 of 20" } }, { text: { str: LONG } }],
    [{ text: { str: pricing } }, {}],
    [{ image: logo, box: [72, 700, 90, 40], text: { str: "Submitted by TSI" } }],
  ];
  return sets.map((pages, i) => {
    const file = path.join(dir, `text-${i}.pdf`);
    fs.writeFileSync(file, buildPdf(pages));
    return file;
  });
}

export async function runScanEval(root = process.cwd()): Promise<ScanScore> {
  const t0 = Date.now();
  const key = path.join(root, FAU_PDF);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "scan-eval-"));
  try {
    const images = await Promise.all(SCAN_PAGES.map((p) => renderPdfPage(key, p, { degrade: SCAN_PROFILE })));
    const stamped = await renderPdfPage(key, 5, { degrade: SCAN_PROFILE });
    const blurred = await renderPdfPage(key, 5, { degrade: UNREADABLE_PROFILE });
    const write = (name: string, pages: FixturePage[]) => {
      const file = path.join(dir, name);
      fs.writeFileSync(file, buildPdf(pages));
      return file;
    };
    const scan = write("scan.pdf", images.map((image) => ({ image })));
    const bates = write("bates.pdf", [{ image: stamped, text: { str: "EXHIBIT 7 - 000123", y: 40 } }]);
    const hidden = write("searchable.pdf", [{ image: stamped, text: { str: "The Contractor shall provide the services described in this invitation to negotiate", hidden: true } }]);
    const glyphless = write("glyphless.pdf", [{ image: stamped, text: { str: "The Contractor shall provide the services described in this invitation to negotiate", font: "GlyphLessFont" } }]);
    const blur = write("blurred.pdf", [{ image: blurred }]);

    const reader = (ocr: "run" | false) => pdfReader({ scans: true, ocr });
    // Detection: what the text read finds, before any engine runs.
    const found = await Promise.all([scan, bates, hidden, glyphless].map((f) => reader(false).read(f)));
    const planted = SCAN_PAGES.length + 3;
    const detected = flagged(found[0]) + flagged(found[1]) + flagged(found[2]) + flagged(found[3]);
    const real = [await reader(false).read(key), ...(await Promise.all(textPdfs(dir).map((f) => reader(false).read(f))))];
    const false_alarms = real.reduce((n, r) => n + flagged(r), 0);

    // The scan, read off its pictures, against the key's own words.
    const keyRead = await reader(false).read(key);
    const keyPassages = keyRead.passages.filter((p) => p.page !== null && SCAN_PAGES.includes(p.page));
    const got = await reader("run").read(scan);
    const onScan = (p: { page: number | null }) => p.page !== null;
    const ocrPassages = got.passages.filter(onScan);
    const word_match = recall(tokens(keyPassages.map((p) => p.text).join(" ")), tokens(ocrPassages.map((p) => p.text).join(" ")));
    // Labels by their place: the scan's page k is the key's page SCAN_PAGES[k-1].
    const labels = (ps: typeof keyPassages, pageOf: (p: number) => number) => new Set(ps.filter((p) => p.label).map((p) => `${pageOf(p.page!)}:${p.label}`));
    const want = labels(keyPassages, (p) => p);
    const have = labels(ocrPassages, (p) => SCAN_PAGES[p - 1]);
    const label_match = want.size ? [...want].filter((l) => have.has(l)).length / want.size : 1;
    const coverage = got.source_chars ? got.passages.reduce((n, p) => n + p.chars, 0) / got.source_chars : 1;
    const marked = ocrPassages.length ? ocrPassages.filter((p) => p.style.ocr?.source === "picture").length / ocrPassages.length : 0;
    const unreadable = await reader("run").read(blur);
    return {
      planted,
      detection: detected / planted,
      false_alarms,
      word_match,
      label_match,
      coverage,
      marked,
      unreadable_named: unreadable.scans!.not_read.some((n) => n.why === "unreadable") && unreadable.passages.length === 0 ? 1 : 0,
      confidence: got.scans!.confidence ?? 0,
      seconds: Math.round((Date.now() - t0) / 1000),
    };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
