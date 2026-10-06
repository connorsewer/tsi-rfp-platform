import type { REQUIRED_FORM_KIND, REQUIRED_FORM_TIMING } from "@/lib/domain/enums";

/** D-150. Which required-form rows count, kept free of imports so every reader can use it. */

export type RequiredFormKind = (typeof REQUIRED_FORM_KIND)[number];
export type RequiredFormTiming = (typeof REQUIRED_FORM_TIMING)[number];

type Sorted = { merged_into: string | null; kind: RequiredFormKind | null; timing?: RequiredFormTiming | null };

/** Shown and counted anywhere forms are: not merged into another, and a file of some kind. */
export const isListedForm = (a: Sorted) => !a.merged_into && a.kind !== "requirement";

/** Due in the submission itself. An unsorted row counts, to stay safe. */
export const isDueWithBid = (a: Sorted) => isListedForm(a) && (a.timing == null || a.timing === "with_bid");

/** "only if bidding an alternate brand": the condition lowercased at the front, after "only". Pure. */
export const onlyWhen = (condition: string | null) => {
  const c = condition?.trim();
  if (!c) return "only in some cases";
  const lower = `${c.charAt(0).toLowerCase()}${c.slice(1)}`;
  // The reader is asked for "if …", but a bare case ("the contract exceeds $100,000") still reads as one.
  return /^(if|when|where|for|unless|once|after|before|upon|on)\b/.test(lower) ? `only ${lower}` : `only if ${lower}`;
};

/** D-167: what a sorted row is called. Kind "document" is an appendix. Pure. */
export const kindWord = (kind: RequiredFormKind | null) => (kind === "document" ? "Appendix" : kind === "form" ? "Form" : null);

/** What it is and when it is due: "Form · With the bid", "Appendix · Only if bidding an alternate brand". Null while not sorted. Pure. */
export function whenDue(a: { kind: RequiredFormKind | null; timing: RequiredFormTiming | null; condition: string | null }): string | null {
  if (a.kind === "requirement") return "A requirement, not a form";
  const due = a.timing === "with_bid" ? "With the bid" : a.timing === "on_award" ? "On award" : a.timing === "only_if" ? `O${onlyWhen(a.condition).slice(1)}` : null;
  if (!due) return null;
  const what = kindWord(a.kind);
  return what ? `${what} · ${due}` : due;
}
