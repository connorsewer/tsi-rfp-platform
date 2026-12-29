import { bareMarker } from "./labels";
import type { PageRules } from "./pdf-tables";
import type { TablePlace } from "./tables";
import type { PassageShape } from "./types";

/** A PDF page's text runs, and the lines they make: what `pdf-layout.ts` and `pdf-table-rows.ts` cut passages from. */

/** One text-content item from pdf.js, with the font resolved. */
export interface PdfRun {
  /** Index of the item in the page's `getTextContent().items`: the anchor a page's text layer can find again. */
  i: number;
  str: string;
  /** Font name without its subset prefix ("Liberation-Sans-Bold"). */
  font: string;
  bold: boolean;
  size: number;
  /** Baseline origin in PDF user space (y up). */
  x: number;
  y: number;
  w: number;
  /** Not rotated or skewed: rotated text is kept, one run to a line. */
  upright: boolean;
  /** D-311: the key of each U+FFFD in `str`, in order ("Calibri#415"), when the page's glyphs could be matched. Gone once the letters are filled. */
  glyphs?: string[];
}

export interface PdfPageRuns {
  page: number;
  width: number;
  height: number;
  /** The page box's lower edge in user space (usually 0). */
  bottom?: number;
  runs: PdfRun[];
  /** What the page's operators say about scans; absent for pages built by hand (tests, scanned pages read from a picture). */
  signals?: import("./scan-detect").PageSignals;
  /** The straight lines the page draws (D-651); absent when there are none, or so many that the page is a drawing. */
  rules?: PageRules;
}

export interface Segment {
  x0: number;
  x1: number;
  runs: PdfRun[];
}

export interface Line {
  page: number;
  /** Stream position of its first run: lines keep the order the file draws them in. */
  order: number;
  runs: PdfRun[];
  y: number;
  x0: number;
  x1: number;
  size: number;
  marker?: Line;
  furniture?: boolean;
  table?: boolean;
}

export interface Block {
  page: number;
  lines: Line[];
  shape: PassageShape;
  /** Left edge of the text after any marker: where a wrapped line goes back to. */
  x0: number;
  size: number;
  /** A marker drawn as its own object, joined back by position. */
  detached?: Line;
  /** Started by a printed label or bullet at the start of its text. */
  labelled: boolean;
  /** Column starts, for a table row. */
  columns?: number[];
  /** The rest of the passage, on the next page. */
  carried?: Block;
  /** D-651: a row of a drawn table, as the lines in each of its cells, left to right; a blank cell has none. */
  cells?: Line[][];
  /** Where it sits in its table. */
  place?: TablePlace;
}

export const ws = (s: string) => s.trim() === "";
export const right = (r: PdfRun) => r.x + r.w;
/** Ends a sentence, a clause or a list lead-in. */
export const CLOSED = /[.?!;:]["”’')\]]*$/;

export function lineFrom(page: number, runs: PdfRun[]): Line {
  const body = runs.filter((r) => !ws(r.str));
  const rs = body.length ? body : runs;
  return {
    page,
    order: runs[0].i,
    runs,
    y: rs[0].y,
    x0: Math.min(...rs.map((r) => r.x)),
    x1: Math.max(...rs.map(right)),
    size: Math.max(...rs.map((r) => r.size)),
  };
}

/** Runs in stream order become lines: same baseline, moving right. A run that jumps back left or to another height starts a line. */
export function buildLines(page: PdfPageRuns): Line[] {
  const lines: Line[] = [];
  let cur: PdfRun[] = [];
  let pending: PdfRun[] = [];
  /** Where the line being built sits: its baseline, its tallest run, and where its last run ends. */
  let at = null as { y: number; size: number; right: number } | null;
  const onLine = (run: PdfRun, a: { y: number; size: number } | null) => !!a && Math.abs(run.y - a.y) <= 0.4 * Math.max(run.size, a.size);
  for (const run of page.runs) {
    if (ws(run.str)) {
      // Spaces and empty runs belong to whatever line they sit on; one that sits on no line waits for the next.
      if (onLine(run, at)) cur.push(run);
      else pending.push(run);
      continue;
    }
    const same: boolean = run.upright && onLine(run, at) && run.x >= (at?.right ?? 0) - 0.5 * run.size;
    if (!same) {
      if (cur.length) lines.push(lineFrom(page.page, cur));
      cur = [];
      at = null;
    }
    cur.push(...pending, run);
    pending = [];
    at = { y: at ? at.y : run.y, size: Math.max(run.size, at?.size ?? 0), right: right(run) };
    if (!run.upright) {
      // Rotated text is kept one run to a line.
      lines.push(lineFrom(page.page, cur));
      cur = [];
      at = null;
    }
  }
  if (pending.length) {
    if (cur.length) cur.push(...pending);
    else if (lines.length) lines[lines.length - 1].runs.push(...pending);
  }
  if (cur.length) lines.push(lineFrom(page.page, cur));
  return lines;
}

/** Text of a set of runs on one line: a space where the file leaves a gap but draws no space. */
export function joinRuns(runs: PdfRun[]): string {
  let out = "";
  let prev: PdfRun | null = null;
  for (const r of runs) {
    const apart = prev && (Math.abs(r.y - prev.y) > 0.4 * r.size || r.x - right(prev) > 0.12 * r.size);
    if (apart && out && !/\s$/.test(out) && !/^\s/.test(r.str)) out += " ";
    out += r.str;
    if (r.str.length) prev = r;
  }
  return out.replace(/\s+/g, " ").trim();
}

/**
 * A line split where it has a wide gap: the cells of a table row. A gap is empty space wider than
 * 1.25 em, or a space drawn wider than 1.2 em (portal exports fill cell gaps with one wide space;
 * a justified line's spaces stay near 1 em).
 */
export function segments(line: Line): Segment[] {
  const runs = [...line.runs].sort((a, b) => a.x - b.x);
  const out: Segment[] = [];
  let gapRun = false;
  for (const r of runs) {
    if (ws(r.str)) {
      if (r.w > 1.2 * r.size) gapRun = true;
      continue;
    }
    const last = out[out.length - 1];
    if (last && !gapRun && r.x - last.x1 <= 1.25 * r.size) {
      last.runs.push(r);
      last.x1 = Math.max(last.x1, right(r));
    } else out.push({ x0: r.x, x1: right(r), runs: [r] });
    gapRun = false;
  }
  return out;
}

export const lineText = (line: Line) => joinRuns(line.runs);

/** Joins each marker drawn as its own object to the line at its height just right of it. */
export function attachMarkers(lines: Line[]): Line[] {
  const markers = new Set<Line>();
  for (const m of lines) {
    if (!bareMarker(lineText(m))) continue;
    let best: Line | null = null;
    let bestGap = Infinity;
    for (const t of lines) {
      if (t === m || t.marker || markers.has(t) || bareMarker(lineText(t))) continue;
      if (Math.abs(t.y - m.y) > 0.4 * Math.max(t.size, m.size)) continue;
      const gap = t.x0 - m.x1;
      if (gap < -1 || gap > 8 * m.size) continue;
      if (gap < bestGap) {
        best = t;
        bestGap = gap;
      }
    }
    if (best) {
      best.marker = m;
      markers.add(m);
    }
  }
  return lines.filter((l) => !markers.has(l));
}
