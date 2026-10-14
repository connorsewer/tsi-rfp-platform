import type { OcrPage } from "./ocr";
import type { PdfPageRuns, PdfRun } from "./pdf-layout";
import { countChars, type Passage, type PassageOcr } from "./types";

/**
 * Parsing step 4: turns what the engine found on a scanned page into the runs the PDF cutter takes,
 * and marks the passages cut from them. Pure. One run to a word, so the cutter's table-cell split keeps
 * working; a line's words share one baseline and one size (from the engine's row height), because the
 * engine says nothing of fonts.
 */

/** Scanned-page runs count up from here, so they never meet a text run's index on a stamped page. */
export const OCR_RUN_BASE = 1_000_000;

/** Words under this sureness are doubtful. */
export const DOUBT_BELOW = 70;
/** A page the engine is under this sure of (as a whole) isn't kept: nothing is better than words nobody can trust. */
export const NOT_READ_BELOW = 60;
/** A page with fewer characters than this after reading is treated as not read. */
export const NOT_READ_CHARS = 20;

/** Any token holding a digit, $ or %: the words a person checks whatever the engine says of them. */
export const DIGIT_TOKEN = /[\d$%]/;

export interface ScanRuns {
  runs: PdfRun[];
  /** Sureness of each run, by its `i`. */
  conf: Map<number, number>;
}

/** The page's words as runs, line sizes snapped to the page's usual one so body lines don't jitter apart. */
export function ocrRuns(page: OcrPage): ScanRuns {
  const sizes = [...new Set(page.words.map((w) => w.line))].map((line) => page.words.find((w) => w.line === line)!.line_size).sort((a, b) => a - b);
  const usual = sizes.length ? sizes[Math.floor(sizes.length / 2)] : 10;
  const snap = (size: number) => (Math.abs(size - usual) <= usual * 0.25 ? usual : size);
  const runs: PdfRun[] = [];
  const conf = new Map<number, number>();
  page.words.forEach((w, k) => {
    const i = OCR_RUN_BASE + k;
    runs.push({ i, str: w.text, font: "", bold: false, size: snap(w.line_size), x: w.x0, y: w.line_base, w: w.x1 - w.x0, upright: true });
    conf.set(i, w.conf);
  });
  return { runs, conf };
}

/** Why a page's reading isn't kept, or null when it is. */
export function unreadable(page: OcrPage, runs: PdfRun[]): "blank" | "unreadable" | null {
  if (!runs.length) return "blank";
  if (page.confidence < NOT_READ_BELOW || countChars(runs.map((r) => r.str).join("")) < NOT_READ_CHARS) return "unreadable";
  return null;
}

/** The share of `runs` a passage's anchors cover, by index, per page. */
function runsOf(p: Passage): Map<number, number[]> {
  const out = new Map<number, number[]>();
  for (const span of p.anchor) {
    if (!("runs" in span)) continue;
    const ranges = out.get(span.page) ?? [];
    for (const [from, to] of span.runs) ranges.push(from, to);
    out.set(span.page, ranges);
  }
  return out;
}

/**
 * Marks the passages cut from scanned pages with how they were read. `picture`: each page's run
 * sureness; `layer`: pages whose own hidden text layer was kept. A passage over both kinds is marked by the picture.
 */
export function markScanPassages(passages: Passage[], picture: Map<number, ScanRuns>, layer: ReadonlySet<number>): void {
  for (const p of passages) {
    const spans = runsOf(p);
    const words: Array<{ word: string; conf: number }> = [];
    let onPicture = false;
    let onLayer = false;
    for (const [page, ranges] of spans) {
      const scan = picture.get(page);
      if (scan) {
        for (const r of scan.runs) {
          for (let k = 0; k < ranges.length; k += 2) {
            if (r.i >= ranges[k] && r.i <= ranges[k + 1]) {
              onPicture = true;
              words.push({ word: r.str, conf: scan.conf.get(r.i) ?? 0 });
              break;
            }
          }
        }
      } else if (layer.has(page)) onLayer = true;
    }
    if (!onPicture && !onLayer) continue;
    const digit_tokens = p.text.split(/\s+/).filter((t) => DIGIT_TOKEN.test(t)).length;
    const weight = words.reduce((n, w) => n + w.word.length, 0);
    const ocr: PassageOcr = onPicture
      ? {
          source: "picture",
          confidence: weight ? Math.round(words.reduce((n, w) => n + w.conf * w.word.length, 0) / weight) : null,
          doubtful: words.filter((w) => w.conf < DOUBT_BELOW).slice(0, 40),
          digit_tokens,
        }
      : { source: "layer", confidence: null, doubtful: [], digit_tokens };
    p.style = { ...p.style, ocr };
  }
}

/** Pages a reader keeps text runs for: the text pages as they are, a stamped page's stamp, none for a page whose layer isn't words. */
export function withoutRuns(page: PdfPageRuns): PdfPageRuns {
  return { ...page, runs: [] };
}
