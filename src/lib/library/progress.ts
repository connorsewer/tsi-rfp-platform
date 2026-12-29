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

/**
 * Library review progress as one set of numbers (`libraryReviewProgress` in review-progress.ts),
 * drawn the same on Today, the Library's To review tab and page, and Entries' count line
 * (docs/ui/pages/app-map.md, "facts everywhere"). Each number has one word, in REVIEW_COUNT_WORDS.
 */
export interface LibraryReviewProgress {
  /** Library › To review's queue: sent back ("in review") or stale, then usable answers nobody has reviewed yet. */
  toReview: number;
  /** Entries in circulation at each trust state, as Entries' Trust facet counts them. */
  inReview: number;
  unreviewed: number;
  stale: number;
  approved: number;
  /** The top-100 review: the most-used entries still in use, and how many of them a person has reviewed. */
  top: { size: number; reviewed: number };
}

/** The one word for each number. "Waiting" is not one of them: it means another person's turn (Today's Waiting on others). */
export const REVIEW_COUNT_WORDS = {
  toReview: "to review",
  inReview: "in review",
  unreviewed: "unreviewed",
  stale: "stale",
  approved: "approved",
  reviewed: "reviewed",
} as const;

const grouped = (n: number) => n.toLocaleString("en-US");

/** "76 to review", "2 of 78 reviewed": a number with its word, grouped en-US. */
export const reviewCount = (n: number, word: keyof typeof REVIEW_COUNT_WORDS) => `${grouped(n)} ${REVIEW_COUNT_WORDS[word]}`;

/** Today's top-100 line: "2 of 78 reviewed · 76 to review". */
export const topReviewLine = (p: LibraryReviewProgress) => `${grouped(p.top.reviewed)} of ${grouped(p.top.size)} ${REVIEW_COUNT_WORDS.reviewed} · ${reviewCount(p.toReview, "toReview")}`;
