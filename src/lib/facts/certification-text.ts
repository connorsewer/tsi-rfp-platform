import { monthDayYear } from "@/lib/format/date";
import type { CertificationStatus, Standard } from "@/lib/governance/standards";

/**
 * D-553. The words of a certification fact, with no database: the page's form shows what the fact will
 * read before it is saved, and the server writes the same sentence from the same function.
 */

export type CertificationFields = { status: CertificationStatus; version: string | null; valid_through: string | null };

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** Refusal in plain words, or null when the fields can be written. */
export function certificationProblem(f: Partial<CertificationFields>): string | null {
  if (f.status && !["held", "aligned", "not_held"].includes(f.status)) return "Choose Held, Aligned or Not held.";
  if (f.version && !/^\d+(?:\.\d+)*$/.test(f.version.trim())) return 'Give the version as numbers, for example "4.0".';
  if (f.valid_through && !DAY.test(f.valid_through)) return "Give the valid-through day as a date.";
  return null;
}

const named = (standard: Pick<Standard, "name">, version: string | null) => (version ? `${standard.name} ${version}` : standard.name);

/** The status sentence the fact opens with: "PCI DSS 4.0. Held.", "ISO 27001 aligned.", "HITRUST. Not held." */
const head = (standard: Pick<Standard, "name">, f: CertificationFields) =>
  f.status === "held" ? `${named(standard, f.version)}. Held.` : f.status === "aligned" ? `${named(standard, f.version)} aligned.` : `${named(standard, f.version)}. Not held.`;

/** What follows the status: "Not certified." for an aligned standard, then a held report's last day. */
const tail = (f: CertificationFields) =>
  `${f.status === "aligned" ? " Not certified." : ""}${f.status === "held" && f.valid_through ? ` Valid through ${monthDayYear(f.valid_through)}.` : ""}`;

/**
 * The sentence the fact reads: "PCI DSS 4.0. Held.", "ISO 27001 aligned. Not certified.", "HITRUST.
 * Not held." A held report's last day follows; `note` adds words (a PCI level) and never a second status.
 */
export function certificationText(standard: Pick<Standard, "name">, f: CertificationFields, note?: string | null): string {
  const extra = note?.trim() ? ` ${note.trim().replace(/([^.!?])$/, "$1.")}` : "";
  return `${head(standard, f)}${tail(f)}${extra}`;
}

/** The words a person added after the generated sentence, or "" when the fact reads only what Signet wrote (or was typed free). */
export function certificationNote(standard: Pick<Standard, "name">, f: CertificationFields, value_text: string): string {
  const made = certificationText(standard, f);
  return value_text.startsWith(made) ? value_text.slice(made.length).trim() : "";
}

/**
 * Design MUST 1: the table shows the status word once, in its own place, and this line says only what
 * the status word does not: the version, "Not certified", the last day, the note. Free words typed in the
 * general form show whole, since Signet cannot tell which part is the status.
 */
export function certificationExtras(standard: Pick<Standard, "name">, f: CertificationFields, value_text: string): string {
  const h = head(standard, f);
  if (!value_text.startsWith(h)) return value_text;
  return [f.version, value_text.slice(h.length).trim()].filter(Boolean).join(" · ");
}

/**
 * The line under the status choice: what the compliance check does differently once it is saved. The
 * check is a record a person reads, never a gate (D-545), so the line says "flag", never "block".
 */
export function statusChangeLine(standard: Pick<Standard, "name">, from: CertificationStatus | null, to: CertificationStatus): string | null {
  if (from === to) return null;
  const n = standard.name;
  const what =
    to === "held"
      ? `Signet will stop flagging "${n} certified" in answers.`
      : to === "aligned"
        ? `Signet will flag any answer that says TSI holds ${n}, and accept "${n} aligned".`
        : `Signet will flag any answer that says TSI holds ${n}, and accept "aligned with ${n}".`;
  return `${what} Your name is recorded with this change, and Undo puts it back.`;
}

/** A certification fact as a page shows it: its standard, status and the words beside the status (MUST 1). */
export interface CertificationShown {
  standard: string;
  name: string;
  versioned: boolean;
  status: CertificationStatus;
  version: string | null;
  valid_through: string | null;
  /** The line after the status word: version, "Not certified", last day, note. */
  extras: string;
  /** The words a person added after Signet's sentence, which the form gives back to edit. */
  note: string;
}

/** D-602: a company's own position (TSI Canada), with who set it, when, and where it comes from. */
export interface CompanyCertificationShown extends CertificationShown {
  set_by: string;
  set_at: string;
  source: string | null;
}
