import { blanksIn, CLIENT_FIELD } from "@/lib/retrieve/import/tidy";
import { plainText } from "@/lib/text/rich";

/**
 * Audit L-12. Copying an entry's answer for use elsewhere: the words without formatting marks,
 * and a note that says whether it may be used, on what conditions, and what still has to be
 * filled in. Pure and client-safe.
 */

/** Merge fields and blanks in the text, in the order they first appear. */
export function fillIns(text: string): string[] {
  return [...(text.includes(CLIENT_FIELD) ? [CLIENT_FIELD] : []), ...blanksIn(text)];
}

/** Splits text around its merge fields and blanks, so a page can mark them. */
export function splitFillIns(text: string): Array<string | { fill: string }> {
  const marks = fillIns(text);
  if (!marks.length) return [text];
  const re = new RegExp(`(${marks.map((m) => m.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`, "g");
  return text.split(re).map((part, i) => (i % 2 ? { fill: part } : part)).filter((p) => p !== "");
}

const USE: Record<string, string> = {
  approved_trusted: "Approved",
  approved_with_conditions: "Approved with conditions",
  imported_unreviewed: "Not reviewed yet: check it before it goes out",
  review_needed: "In review: check it before it goes out",
  stale: "Stale: check it before it goes out",
  reference_only: "For background only, not for an answer",
  opportunity_specific: "Written for one RFP: check it fits",
  superseded: "Replaced by a newer entry",
  archived: "Archived",
  rejected: "Rejected",
};

/** What to copy, and the toast that says what was copied. */
export function copyAnswer(input: { body: string; trust_status: string; conditions: string | null }): { text: string; notice: string; detail: string | null } {
  const text = plainText(input.body).trim();
  const fills = fillIns(text);
  const parts = [
    input.conditions ? `Use only if: ${input.conditions.trim().replace(/[.\s]+$/, "")}` : null,
    fills.length ? `Fill in ${fills.length === 1 ? "" : `${fills.length} places: `}${fills.slice(0, 4).join(", ")}${fills.length > 4 ? ", …" : ""}` : null,
  ].filter((p): p is string => !!p);
  return { text, notice: `Copied. ${USE[input.trust_status] ?? "Check its status before use"}.`, detail: parts.length ? parts.join(". ") + "." : null };
}
