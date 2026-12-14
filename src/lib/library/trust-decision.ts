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
  label: string;
  act: string;
  /** Past tense for the toast: "<past> as Nikki Parker". */
  past: string;
  /** What the form asks for: a reason (never required, D-545) or the conditions (the choice itself, so required). */
  needs: "nothing" | "note" | "conditions";
  /** What the reason is for, shown under the field. */
  hint: string;
}

export const TRUST_CHOICE_SPEC: Record<TrustChoice, TrustChoiceSpec> = {
  // AGENTS.md rule 12: promoting an entry to trusted asks for a reason; a blank one records "No reason given."
  approve_trusted: { to: "approved_trusted", label: "Approve as trusted", act: "Approve as trusted", past: "Approved as trusted", needs: "note", hint: "Writers can use it as is. Say why it can be trusted." },
  approve_conditions: { to: "approved_with_conditions", label: "Approve with conditions", act: "Approve with conditions", past: "Approved with conditions", needs: "conditions", hint: "Say when it can be used, and when it cannot." },
  return_review: { to: "review_needed", label: "Return to review", act: "Return to review", past: "Returned to review", needs: "note", hint: "Say what needs checking." },
  reference_only: { to: "reference_only", label: "Reference only", act: "Mark reference only", past: "Marked reference only", needs: "nothing", hint: "Readable for background, never pasted into an answer." },
  reject: { to: "rejected", label: "Reject", act: "Reject entry", past: "Rejected", needs: "note", hint: "Say why it cannot be used." },
};

/** Retiring keeps an entry on the record and out of search and drafting. Bulk and the entry's own page offer it. */
export const RETIRE_SPEC: TrustChoiceSpec = { to: "archived", label: "Retire", act: "Retire entry", past: "Retired", needs: "note", hint: "Kept on the record, never searched or drafted from." };

/** The entry page's choices: the five above, with Retire before Reject. */
export const ENTRY_CHOICES = ["approve_trusted", "approve_conditions", "return_review", "reference_only", "archive", "reject"] as const;
export type EntryChoice = (typeof ENTRY_CHOICES)[number];
export const entryChoiceSpec = (c: EntryChoice): TrustChoiceSpec => (c === "archive" ? RETIRE_SPEC : TRUST_CHOICE_SPEC[c]);
export const isEntryChoice = (value: string): value is EntryChoice => (ENTRY_CHOICES as readonly string[]).includes(value);

export const APPROVALS = new Set<string>(["approve_trusted", "approve_conditions"]);
/**
 * Whether the form asks for a reason: its choice asks for one, or it approves over a blocked claim or a contradicted figure.
 * Never required (D-545, D-632): a blank reason records "No reason given." The entry's sheet, the review queue and Ask's card ask it alike.
 */
export const trustReasonAsked = (spec: { needs: string } | null, choice: string | null, blocking: boolean): boolean => spec?.needs === "note" || (blocking && !!choice && APPROVALS.has(choice));
/** Under the reason when one is asked for; the act records either way. */
export const REASON_ASKED = "Say why. Left empty, Signet records \u201cNo reason given.\u201d with your name.";

/** Prefix that marks the conditions inside a ledger note, so the item page can read them back. */
export const CONDITIONS_PREFIX = "Conditions: ";

/** The conditions written with the latest "approve with conditions", if the note carries them. */
export function conditionsFromNote(note: string | null | undefined): string | null {
  if (!note) return null;
  const line = note.split("\n").find((l) => l.startsWith(CONDITIONS_PREFIX));
  return line ? line.slice(CONDITIONS_PREFIX.length).trim() || null : null;
}
