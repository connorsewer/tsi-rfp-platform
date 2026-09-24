/**
 * D-049 (audit L-03). What the refine and tagging passes found on an entry, as flags a person
 * can filter on. Pure: the Library list, the bulk hold-back and the review queue all read it.
 */

export const CLEANUP_FLAGS = ["folded", "conflict", "no_answer", "out_of_date", "one_client", "not_in_export"] as const;
export type CleanupFlag = (typeof CLEANUP_FLAGS)[number];

export const CLEANUP_LABELS: Record<CleanupFlag, string> = {
  folded: "Duplicate copy",
  conflict: "Conflicting facts",
  no_answer: "No real answer",
  out_of_date: "Likely out of date",
  one_client: "One client only",
  not_in_export: "Not in last export",
};

/** Statuses that take an entry out of circulation. The list hides them unless asked. */
export const RETIRED_TRUST = ["archived", "superseded", "rejected"] as const;

export interface CleanupSource {
  metadata: Record<string, unknown> | null;
  last_reviewed_at: string | null;
}

export function cleanupFlags(item: CleanupSource): CleanupFlag[] {
  const m = item.metadata ?? {};
  const refine = m.refine as { duplicate_of?: string; conflicts_with?: unknown[]; quality?: string[] } | undefined;
  const enrichment = m.enrichment as { out_of_date?: boolean; client_specific?: boolean; at?: string } | undefined;
  const out: CleanupFlag[] = [];
  if (refine?.duplicate_of) out.push("folded");
  if (refine?.conflicts_with?.length) out.push("conflict");
  if (refine?.quality?.some((q) => q === "empty" || q === "pointer_only")) out.push("no_answer");
  // A review after the tagging pass's read settles it.
  if (enrichment?.out_of_date && (!item.last_reviewed_at || (enrichment.at ?? "") > item.last_reviewed_at)) out.push("out_of_date");
  if (enrichment?.client_specific) out.push("one_client");
  if (m.not_in_export) out.push("not_in_export");
  return out;
}

/** The flags that keep an entry out of a bulk approval, each worded for the hold-back list. */
const HOLDS: Partial<Record<CleanupFlag, string>> = {
  folded: "folded into another entry",
  conflict: "may contradict another entry",
  no_answer: "has no usable answer",
  out_of_date: "reads as out of date",
};

export function approvalHoldFrom(flags: readonly CleanupFlag[]): string | null {
  const f = flags.find((x) => HOLDS[x]);
  return f ? HOLDS[f]! : null;
}
