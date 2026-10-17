import type { LibraryHealth } from "@/lib/library/load";

/**
 * X-11: Library review progress, computed once from `libraryHealth` and read by every component
 * that shows it (the Library health line, Insights > Library), so "reviewed", "never reviewed"
 * and "approved" are the same numbers on both. Pure; it changes no query and no label.
 */
export interface LibraryProgress {
  total: number;
  approved: number;
  /** Entries someone has reviewed at least once. */
  reviewed: number;
  /** Entries nobody has ever reviewed: total less reviewed. */
  neverReviewed: number;
  /** Sent back for another look (trust "review needed"). */
  inReview: number;
  stale: number;
  /** Approved over total, 0 to 1; null when the library is empty. */
  approvedShare: number | null;
}

export function libraryProgress(h: LibraryHealth): LibraryProgress {
  return {
    total: h.total,
    approved: h.approved,
    reviewed: h.reviewed,
    neverReviewed: Math.max(0, h.total - h.reviewed),
    inReview: h.reviewNeeded,
    stale: h.stale,
    approvedShare: h.total ? h.approved / h.total : null,
  };
}
