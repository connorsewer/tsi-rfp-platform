import { bareMarker } from "./labels";
import type { OcrPage } from "./ocr";
import type { PdfPageRuns, PdfRun } from "./pdf-layout";

/**
 * D-351: a list number drawn as a picture, not as text (Joana, State of Minnesota: the "1." "2." "3." in front
 * of the Phase headings). The text reader sees nothing there, so the heading lost its number. The scanned-page
 * engine reads just those small pictures, and each number it is sure of goes in as a run of the line it
 * numbers, so the cutter joins it as that line's marker (`attachMarkers` in `pdf-layout.ts`) and the passage
 * gets its label. Pure, so the rules are tested without a file.
 */

export type Box = [number, number, number, number];

/** Picture-read runs count up from here, past the scanned pages' own (`OCR_RUN_BASE`). */
export const MARK_RUN_BASE = 2_000_000;

/** The engine must be at least this sure of a number. A wrong number misleads more than none. */
export const MARK_SURE = 80;

const overlaps = (a: Box, x0: number, y0: number, x1: number, y1: number) => a[0] < x1 && x0 < a[2] && a[1] < y1 && y0 < a[3];

/** A run's box, from its baseline and size. */
const runBox = (r: PdfRun): Box => [r.x, r.y - 0.25 * r.size, r.x + r.w, r.y + 0.9 * r.size];

export interface MarkerPicture {
  box: Box;
  /** The run the picture would number: the first text right of it on its line. */
  run: PdfRun;
}

/**
 * The small pictures that sit where a list number would: no text over them, no taller than the line,
 * and the first text to their right on the same line starts within two of its letters' widths.
 */
export function markerPictures(page: PdfPageRuns): MarkerPicture[] {
  const pictures = page.signals?.pictures ?? [];
  const runs = page.runs.filter((r) => r.upright && r.str.trim());
  const out: MarkerPicture[] = [];
  for (const box of pictures) {
    const [x0, y0, x1, y1] = box;
    if (runs.some((r) => overlaps(runBox(r), x0, y0, x1, y1))) continue;
    const mid = (y0 + y1) / 2;
    const beside = runs
      .filter((r) => mid >= r.y - 0.25 * r.size && mid <= r.y + 0.9 * r.size && y1 - y0 <= 1.4 * r.size && r.x >= x1 - 1 && r.x - x1 <= 2 * r.size)
      .sort((a, b) => a.x - b.x)[0];
    if (!beside) continue;
    // Nothing of the line between the picture and the run: the picture is in front of the line, not inside it.
    if (runs.some((r) => r !== beside && Math.abs(r.y - beside.y) <= 0.4 * r.size && r.x < beside.x && r.x + r.w > x1)) continue;
    out.push({ box, run: beside });
  }
  return out;
}

/**
 * "2." "10." "B)" "(iv)" "4.1": a number or letter with its mark, or a dotted number, never a bare digit or a
 * bullet, which a picture of a box could read as.
 */
export function readsAsNumber(word: string): boolean {
  const found = bareMarker(word);
  return !!found?.label && (/[.)]$/.test(word.trim()) || /^\d{1,3}(\.\d{1,3})+$/.test(word.trim()));
}

/**
 * Whether `label` can follow `prev` in an outline: under the same parts, as a child (1 or 2, one may have been
 * dropped) or a next sibling (one or two on). "23.35" after "23.3.4" cannot.
 */
function follows(prev: string, label: string): boolean {
  const p = prev.split(".").map(Number);
  const q = label.split(".").map(Number);
  const last = q[q.length - 1];
  if (q.slice(0, -1).some((n, k) => p[k] !== n)) return false;
  if (p.length >= q.length) return last > p[q.length - 1] && last <= p[q.length - 1] + 2;
  return p.length === q.length - 1 && last >= 1 && last <= 2;
}

/**
 * Keeps the dotted numbers that fit the outline after the number kept before them, in reading order: the
 * engine can drop a dot and read "5.1.1" as "51.1", sure of it. A top-level "N." or a letter always stands.
 */
export function inOutline<R extends PdfRun>(runs: readonly R[]): R[] {
  let prev: string | null = null;
  return runs.filter((r) => {
    const label = bareMarker(r.str)?.label ?? "";
    if (!label) return false;
    if (!/^\d{1,3}(\.\d{1,3})+$/.test(label)) {
      if (/^\d{1,3}$/.test(label)) prev = label;
      return true;
    }
    if (!prev || !follows(prev, label)) return false;
    prev = label;
    return true;
  });
}

/**
 * Runs for the numbers the engine read in a page's marker pictures: each at the picture's place and the
 * numbered line's baseline, font and weight, so a bold heading stays all bold with its number in front.
 */
export function markerRuns(marks: readonly MarkerPicture[], read: OcrPage | undefined, base = MARK_RUN_BASE): PdfRun[] {
  if (!read) return [];
  const out: PdfRun[] = [];
  marks.forEach((m, k) => {
    const [x0, y0, x1, y1] = m.box;
    const pad = 0.5 * m.run.size;
    const words = read.words.filter((w) => (w.x0 + w.x1) / 2 >= x0 - pad && (w.x0 + w.x1) / 2 <= x1 + pad && (w.y0 + w.y1) / 2 >= y0 - pad && (w.y0 + w.y1) / 2 <= y1 + pad);
    if (words.length !== 1 || words[0].conf < MARK_SURE || !readsAsNumber(words[0].text)) return;
    out.push({ i: base + k, str: words[0].text.trim(), font: m.run.font, bold: m.run.bold, size: m.run.size, x: x0, y: m.run.y, w: x1 - x0, upright: true });
  });
  return out;
}
