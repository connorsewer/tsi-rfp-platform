/**
 * The Library-used list's row shape and trust rules, with no database import, so the client list
 * (components/write/library-used.tsx) can use them without pulling the server code in.
 */

export const APPROVED_TRUST = ["approved_trusted", "approved_with_conditions"] as const;
/** Out of circulation: the row still shows, because an answer still cites it. */
export const OUT_OF_CIRCULATION = ["superseded", "archived", "rejected"] as const;

export interface LibraryUsedRow {
  id: string;
  title: string;
  content_type: string;
  version: number;
  trust_status: string;
  domain_tags: string[];
  owner: string | null;
  owner_id: string | null;
  last_reviewed_at: string | null;
  usage_count: number | null;
  cited_by: Array<{ requirement_id: string; label: string }>;
  /** The item's hash differs from the one frozen in a citing answer's snapshot. */
  changed_since_cited: boolean;
  review: { due_at: string | null; reviewer: string } | null;
  /** Cited in this many lost bids and never in a win (D-033): worth a rework. Null otherwise. */
  losses_only: number | null;
}

/** Rows a bulk "Send for review" should pick up: not approved, changed, or only ever in losses; not already requested; still in circulation. */
export function needsReview(r: LibraryUsedRow): boolean {
  return !r.review && !OUT_OF_CIRCULATION.includes(r.trust_status as never) && (!APPROVED_TRUST.includes(r.trust_status as never) || r.changed_since_cited || !!r.losses_only);
}
