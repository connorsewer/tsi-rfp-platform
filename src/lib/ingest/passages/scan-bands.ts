/**
 * Parsing step 4 (design audit C1): how a scanned page's reading is told to a person. Three bands, with the
 * number after the words, never alone, and never "sure": the engine's number is a guess about itself.
 */

import { count } from "@/lib/format/count";

export type ScanBand = "clear" | "some_doubt" | "doubtful";

/** Under this, a word is highlighted as doubtful and a page as doubtful. */
export const DOUBTFUL_UNDER = 70;

export const bandOf = (conf: number): ScanBand => (conf >= 90 ? "clear" : conf >= DOUBTFUL_UNDER ? "some_doubt" : "doubtful");

const BAND_WORD: Record<ScanBand, string> = { clear: "read clearly", some_doubt: "some doubt", doubtful: "doubtful" };

/** "read clearly (94%)", "some doubt (78%)", "doubtful (61%)". */
export const bandLine = (conf: number): string => `${BAND_WORD[bandOf(conf)]} (${Math.round(conf)}%)`;

/** A word the engine was unsure of, as its tip reads: Read as "$10,000", doubtful (62%). */
export const doubtTip = (word: string, conf: number): string => `Read as “${word}”, ${bandLine(conf)}`;

/** A token holding a digit, $ or %: every one is highlighted on a scanned row, whatever the engine thought of it. */
export const isNumberToken = (token: string): boolean => /[\d$%]/.test(token);

/** What a file's scanned pages come to, in one line: "5 of 40 pages are scans, read from the picture, some doubt (78%), 1 page doubtful; 1 page kept the scan\u2019s own text". */
export function scanSummary(
  scan: { pictures: number; layers: number; pending: number; not_read: unknown[]; pages: number | null; confidence: number | null; doubtful_pages: unknown[] },
  form: "long" | "short" = "long",
): string {
  const scanned = scan.pictures + scan.layers + scan.pending + scan.not_read.length;
  // The short form fits a narrow cell: the count, and the band when any page was read from the picture.
  if (form === "short") {
    const n = `${scanned} ${scanned === 1 ? "scan" : "scans"}${scan.pages ? ` of ${scan.pages} pages` : ""}`;
    return scan.pictures && scan.confidence != null ? `${n}, ${bandLine(scan.confidence)}` : n;
  }
  const of = scan.pages ? `${scanned} of ${scan.pages} pages are scans` : `${count(scanned, "page")} ${scanned === 1 ? "is a scan" : "are scans"}`;
  const how = [
    scan.pictures ? `read from the picture${scan.confidence != null ? `, ${bandLine(scan.confidence)}` : ""}${scan.doubtful_pages.length ? `, ${count(scan.doubtful_pages.length, "page")} doubtful` : ""}` : "",
    scan.layers ? `${count(scan.layers, "page")} kept the scan\u2019s own text` : "",
  ].filter(Boolean);
  return how.length ? `${of}, ${how.join("; ")}` : of;
}
