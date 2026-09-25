import { RETIRED_TRUST } from "@/lib/domain/trust-sets";
import type { GovernanceFlag } from "@/lib/domain/schema";
import { keptFlags } from "./facts-flags";
import { outOfDateRead } from "./staleness";

/**
 * D-049 (audit L-03). What the refine and tagging passes found on an entry, as flags a person
 * can filter on. Pure: the Library list, the bulk hold-back and the review queue all read it.
 */

export const CLEANUP_FLAGS = ["folded", "conflict", "facts", "no_answer", "out_of_date", "one_client", "variant", "not_in_export", "image_dependent", "never_used"] as const;
export type CleanupFlag = (typeof CLEANUP_FLAGS)[number];

export const CLEANUP_LABELS: Record<CleanupFlag, string> = {
  folded: "Duplicate copy",
  conflict: "Conflicting facts",
  facts: "Facts to check",
  no_answer: "No real answer",
  out_of_date: "Likely out of date",
  one_client: "One client only",
  variant: "Version of another answer",
  not_in_export: "Not in last export",
  image_dependent: "Needs its pictures",
  never_used: "No recorded use",
};

/**
 * Audit L-22: about half the imported answers show no use in Responsive's history. The list names
 * them so a reviewer can retire the ones nobody needs (bulk Retire); it never holds one back.
 * Only imported answers count: an entry written here has no Responsive history to read.
 */
export const USE_HISTORY_ORIGINS = new Set(["responsive_export", "library_doc"]);
export function neverUsed(row: { origin: string; used: number | null; lastUsed: string | null }): boolean {
  return USE_HISTORY_ORIGINS.has(row.origin) && !row.used && !row.lastUsed;
}

/** Statuses that take an entry out of circulation. The list hides them unless asked. */
export { RETIRED_TRUST };

export interface CleanupSource {
  metadata: Record<string, unknown> | null;
  last_reviewed_at: string | null;
  /** Machine reads of an older text don't count (audit L-15). */
  content_hash?: string | null;
}

export function cleanupFlags(item: CleanupSource): CleanupFlag[] {
  const m = item.metadata ?? {};
  const refine = m.refine as { duplicate_of?: string; conflicts_with?: unknown[]; quality?: string[] } | undefined;
  const enrichment = m.enrichment as { client_specific?: boolean; content_hash?: string } | undefined;
  const out: CleanupFlag[] = [];
  if (refine?.duplicate_of) out.push("folded");
  if (refine?.conflicts_with?.length) out.push("conflict");
  if (refine?.quality?.some((q) => q === "empty" || q === "pointer_only")) out.push("no_answer");
  // A-05: the one out-of-date read, of the current text; a review after it settles it.
  if (outOfDateRead(item)) out.push("out_of_date");
  // L-15: a read of older words doesn't count.
  if (enrichment?.client_specific && (!item.content_hash || !enrichment.content_hash || enrichment.content_hash === item.content_hash)) out.push("one_client");
  // D-051: the facts check (a review after it settles it) and answer families.
  const facts = m.facts_check as { flags?: GovernanceFlag[]; at?: string } | undefined;
  // Filtered live, so a rules change shows here before the library is re-read.
  if (facts?.flags?.length && keptFlags(facts.flags).length && (!item.last_reviewed_at || (facts.at ?? "") > item.last_reviewed_at)) out.push("facts");
  // Only a variant carries Jev's probability; the main answer has none.
  if (typeof (m.family as { probability?: unknown } | undefined)?.probability === "number") out.push("variant");
  if (m.not_in_export) out.push("not_in_export");
  // The importer's read: the answer has pictures and little text beside them, or text that points at them.
  if (m.image_dependent) out.push("image_dependent");
  return out;
}

/** The flags that keep an entry out of a bulk approval, each worded for the hold-back list. */
const HOLDS: Partial<Record<CleanupFlag, string>> = {
  folded: "folded into another entry",
  conflict: "may contradict another entry",
  facts: "states a fact the facts list disagrees with",
  no_answer: "has no usable answer",
  out_of_date: "reads as out of date",
};

export function approvalHoldFrom(flags: readonly CleanupFlag[]): string | null {
  const f = flags.find((x) => HOLDS[x]);
  return f ? HOLDS[f]! : null;
}
