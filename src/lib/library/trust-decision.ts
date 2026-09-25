import type { TRUST_STATUS } from "@/lib/domain/enums";

/**
 * WO-UI-11. The five choices on the Record trust decision form and what each one
 * requires. The act itself is `promoteContentItem`, the only trust writer (always-human
 * list: content promotion to trusted), recorded in `trust-decision-record.ts`. This module is
 * pure, so the forms can import it.
 */

export type TrustStatus = (typeof TRUST_STATUS)[number];

export const TRUST_CHOICES = ["approve_trusted", "approve_conditions", "return_review", "reference_only", "reject"] as const;
export type TrustChoice = (typeof TRUST_CHOICES)[number];

export interface TrustChoiceSpec {
  to: TrustStatus;
  /** The radio label (content-detail.md copy). */
  label: string;
  /** The submit button: a verb and an object. */
  act: string;
  /** Past tense for the toast: "<past> as Nikki Parker". */
  past: string;
  /** What must be written before the act records. */
  needs: "nothing" | "note" | "conditions";
  /** Why the note is required, shown under the field. */
  hint: string;
}

export const TRUST_CHOICE_SPEC: Record<TrustChoice, TrustChoiceSpec> = {
  approve_trusted: { to: "approved_trusted", label: "Approve as trusted", act: "Approve as trusted", past: "Approved as trusted", needs: "nothing", hint: "Writers can use it as is." },
  approve_conditions: { to: "approved_with_conditions", label: "Approve with conditions", act: "Approve with conditions", past: "Approved with conditions", needs: "conditions", hint: "Say when it can be used, and when it can't." },
  return_review: { to: "review_needed", label: "Return to review", act: "Return to review", past: "Returned to review", needs: "note", hint: "Say what needs checking." },
  reference_only: { to: "reference_only", label: "Reference only", act: "Mark reference only", past: "Marked reference only", needs: "nothing", hint: "Readable for background, never pasted into an answer." },
  reject: { to: "rejected", label: "Reject", act: "Reject entry", past: "Rejected", needs: "note", hint: "Say why it can't be used." },
};

export const APPROVALS = new Set<string>(["approve_trusted", "approve_conditions"]);
/** The refusal when an approval over flags has no note; the forms show the same words. */
export const APPROVE_OVER_FLAGS = "This entry makes a claim that is blocked or a figure the facts list disagrees with. Say why you're approving it anyway.";

/** Prefix that marks the conditions inside a ledger note, so the item page can read them back. */
export const CONDITIONS_PREFIX = "Conditions: ";

export function isTrustChoice(value: string): value is TrustChoice {
  return (TRUST_CHOICES as readonly string[]).includes(value);
}

/** The conditions written with the latest "approve with conditions", if the note carries them. */
export function conditionsFromNote(note: string | null | undefined): string | null {
  if (!note) return null;
  const line = note.split("\n").find((l) => l.startsWith(CONDITIONS_PREFIX));
  return line ? line.slice(CONDITIONS_PREFIX.length).trim() || null : null;
}
