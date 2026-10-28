import { HEADING_PRINT, type HeadingPrint } from "@/lib/domain/enums";
import { monthDay } from "@/lib/format/date";

/** D-261: the words the Requirements sheet, Draft and Ask use for how a heading prints. Safe for the page to import. */
export const PRINT_WORDS: Record<HeadingPrint, string> = {
  contents: "In the table of contents",
  inside: "In the response only",
  hidden: "Not included",
};

export const isHeadingPrint = (v: unknown): v is HeadingPrint => (HEADING_PRINT as readonly unknown[]).includes(v);

export interface HeadingPrintView {
  value: HeadingPrint;
  /** `own`: a person set it here. `carried`: a person set the same words on another RFP. `suggested`: nobody has. */
  from: "own" | "carried" | "suggested";
  /** What the app would give it with nobody's setting, and why. */
  suggested: HeadingPrint;
  reason: string;
  /** Who set it and when, on `own` and `carried`; on `carried`, which RFP. */
  by: string | null;
  at: string | null;
  rfp_name: string | null;
  /** No question sits under it, so it doesn't print whatever it is set to. */
  empty: boolean;
}

/** The sentence under the setting on a heading's sheet: who set it, or why it is what it is. */
export function printLine(p: HeadingPrintView, zone: string): string {
  const when = (at: string | null) => (at ? `, ${monthDay(at, zone)}` : "");
  const empty = p.empty && p.value !== "hidden" ? " No question is under it yet, so it is not in the response until a question is added." : "";
  if (p.from === "own") return `Set by ${p.by ?? "a person"}${when(p.at)}.${empty}`;
  if (p.from === "carried") return `${p.by ?? "A person"} set the same heading that way on ${p.rfp_name ?? "another RFP"}${when(p.at)}.${empty}`;
  return `Suggested: ${p.reason.charAt(0).toLowerCase()}${p.reason.slice(1)}${empty}`;
}

