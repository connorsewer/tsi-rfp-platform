import { printable } from "@/lib/text/printable";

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

/** D-416: the RFP's trailing colon, which a heading in TSI's proposals goes without ("Price:" prints "Price"). */
export function withoutTrailingColon(words: string): string {
  const bare = words.replace(/\s*:+\s*$/, "");
  return bare.trim() ? bare : words;
}

/**
 * D-416. A heading as a file for the buyer prints it: `headingWords` without the RFP's trailing colon
 * (Nikki, 2026-11-06). Only the print paths use it. The RFP's words in Signet keep the colon, and so
 * does `headingWords`, which section gates (D-312) match their stored rows by.
 */
export function printedHeading<H extends { requirement_text: string; source_label?: string | null }>(h: H, label: (h: H) => string | null = (r) => r.source_label ?? null): string {
  return withoutTrailingColon(headingWords(h, label));
}
