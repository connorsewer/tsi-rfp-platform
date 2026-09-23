import { eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import type { TRUST_STATUS } from "@/lib/domain/enums";
import { content_items } from "@/lib/domain/schema";
import { promoteContentItem } from "@/lib/domain/trust";

/**
 * WO-UI-11. The five choices on the Record trust decision form and what each one
 * requires. The act itself is `promoteContentItem`, the only trust writer (always-human
 * list: content promotion to trusted). This module only checks the form and words the note.
 */

type TrustStatus = (typeof TRUST_STATUS)[number];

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
  reject: { to: "rejected", label: "Reject", act: "Reject item", past: "Rejected", needs: "note", hint: "Say why it can't be used." },
};

export interface TrustDecisionInput {
  content_item_id: string;
  choice: string;
  actor_id: string;
  note?: string | null;
  conditions?: string | null;
}

export type TrustDecisionResult =
  | { ok: true; message: string; ledger_id: string; to: TrustStatus }
  | { ok: false; message: string };

/** Prefix that marks the conditions inside a ledger note, so the item page can read them back. */
export const CONDITIONS_PREFIX = "Conditions: ";

export function isTrustChoice(value: string): value is TrustChoice {
  return (TRUST_CHOICES as readonly string[]).includes(value);
}

/**
 * Checks the form, then records the act through `promoteContentItem` (ledger row, status,
 * event in one transaction). Refusals write nothing and say what's missing.
 */
export function recordTrustDecisionCore(db: Db, input: TrustDecisionInput): TrustDecisionResult {
  const actor = input.actor_id?.trim() ?? "";
  if (!actor) return { ok: false, message: "A named person records trust decisions. No actor was given." };
  if (!isTrustChoice(input.choice)) return { ok: false, message: "Pick a decision." };
  const spec = TRUST_CHOICE_SPEC[input.choice];
  const note = input.note?.trim() ?? "";
  const conditions = input.conditions?.trim() ?? "";
  if (spec.needs === "note" && !note) return { ok: false, message: `${spec.label} needs a note. ${spec.hint}` };
  if (spec.needs === "conditions" && !conditions) return { ok: false, message: "Approve with conditions needs the conditions." };

  const exists = db.select({ id: content_items.content_item_id }).from(content_items).where(eq(content_items.content_item_id, input.content_item_id)).get();
  if (!exists) return { ok: false, message: "No library item with this id." };

  const parts = [note, spec.needs === "conditions" ? `${CONDITIONS_PREFIX}${conditions}` : ""].filter(Boolean);
  try {
    const ledger = promoteContentItem(db, {
      content_item_id: input.content_item_id,
      to: spec.to,
      actor_id: actor,
      note: parts.length ? parts.join("\n") : undefined,
    });
    return { ok: true, message: spec.past, ledger_id: ledger.ledger_id, to: spec.to };
  } catch (err) {
    return { ok: false, message: (err as Error).message };
  }
}

/** The conditions written with the latest "approve with conditions", if the note carries them. */
export function conditionsFromNote(note: string | null | undefined): string | null {
  if (!note) return null;
  const line = note.split("\n").find((l) => l.startsWith(CONDITIONS_PREFIX));
  return line ? line.slice(CONDITIONS_PREFIX.length).trim() || null : null;
}
