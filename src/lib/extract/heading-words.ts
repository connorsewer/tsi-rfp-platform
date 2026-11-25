import { printable } from "@/lib/text/printable";
import { clipAtWord } from "@/lib/text/clip";

/**
 * A heading as the response writes it: the RFP's number, then its words ("3.1 Scope of Work"),
 * as the RFP reads (Nikki, FAU 2026-10-16), with the RFP's own mark after it ("5. Proposal
 * Requirements", "A. Organizational Overview": Nikki, RIHCA 2026-10-21). `label` is the RFP's
 * `printedLabels`; the words go through `printable`.
 */
export function headingWords<H extends { requirement_text: string; source_label?: string | null }>(h: H, label: (h: H) => string | null = (r) => r.source_label ?? null): string {
  const printed = label(h)?.trim();
  const words = printable(h.requirement_text).trim();
  if (!printed) return words;
  // "1" over "1. Purpose" is already written, and so is a "5." a person typed; "1" over "10-Year Plan" is not.
  const bare = /^\((.+)\)$/.exec(printed)?.[1] ?? printed.replace(/[.):]$/, "");
  const written = words.startsWith(bare) && /^(?:\s|[.):]|$)/.test(words.slice(bare.length));
  return written ? words : `${printed} ${words}`;
}

/** D-416: a heading this long is a sentence the read ran on ("Proposals will be evaluated using the following criteria:"), and keeps its colon. */
const SHORT_HEADING_WORDS = 8;

/**
 * D-416: the RFP's trailing colon, which a short heading in TSI's proposals goes without ("Price:"
 * prints "Price"). A heading of more than eight words keeps it, since without it the sentence reads broken.
 */
export function withoutTrailingColon(words: string): string {
  const bare = words.replace(/\s*:+\s*$/, "");
  if (!bare.trim() || printable(bare).trim().split(/\s+/).length > SHORT_HEADING_WORDS) return words;
  return bare;
}

/**
 * D-416. A heading as a file for the buyer prints it: `headingWords`, with a short heading's trailing
 * colon left off (Nikki, 2026-11-06). Only the print paths use it. The RFP's words in Signet keep the
 * colon, and so does `headingWords`, which section gates (D-312) match their stored rows by. The count is
 * of the heading's own words, not its number.
 */
export function printedHeading<H extends { requirement_text: string; source_label?: string | null }>(h: H, label: (h: H) => string | null = (r) => r.source_label ?? null): string {
  const words = headingWords(h, label);
  const own = printable(h.requirement_text).trim();
  return withoutTrailingColon(own) === own ? words : words.replace(/\s*:+\s*$/, "");
}

/** D-578: a heading longer than this is clipped at a word in a path line. */
const PATH_HEADING_MAX = 80;
/** D-578: a path line longer than this drops its outer headings first, so the nearest ones stay. */
export const PATH_LINE_MAX = 240;

/**
 * D-578. The headings a row sits under, outermost first, as one line an expert reads above a gate
 * ("14 Confidentiality and Safeguarding of University Records › 14.1 Notice of Impermissible Use"),
 * and the gates export's Section column. `path` is the row's `headingPaths` entry; a heading row's own
 * entry ends with itself, which is left off. Each heading is clipped at a word; a line still too long
 * drops headings from the outside and starts with "… ›". Null when the row sits under no heading.
 */
export function headingPathLine<H extends { requirement_id: string; requirement_text: string; source_label?: string | null }>(path: readonly H[], self?: string, max = PATH_LINE_MAX): string | null {
  const parts = path.filter((h) => h.requirement_id !== self).map((h) => clipAtWord(headingWords(h), PATH_HEADING_MAX)).filter(Boolean);
  if (!parts.length) return null;
  let line = parts.join(" › ");
  for (let from = 1; line.length > max && from < parts.length; from++) line = `… › ${parts.slice(from).join(" › ")}`;
  return line.length > max ? clipAtWord(line, max) : line;
}
