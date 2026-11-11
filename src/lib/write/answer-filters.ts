/**
 * The answer list's filters, kept free of server imports so the client list can use them
 * without pulling the drafter (and node:fs) into the browser bundle.
 */

import { isApprovedStatus } from "@/lib/review/approved";

/**
 * "mine" reads as Needs me: questions I own that aren't approved yet. "flagged" is an
 * answer with a blocked or contradicting claim. Every filter always shows, so the bar never shifts.
 */
export type AnswerFilter = "all" | "mine" | "todraft" | "review" | "flagged" | "approved";
export const ANSWER_FILTERS: readonly AnswerFilter[] = ["all", "mine", "todraft", "review", "flagged", "approved"];

/** The list's filters on the page: the answer filters, and D-204's answers with an open comment, which the page counts itself. */
export type ListFilter = AnswerFilter | "comments";
export const LIST_FILTERS: readonly ListFilter[] = [...ANSWER_FILTERS, "comments"];

export interface AnswerRow {
  requirement_id: string;
  label: string;
  text: string;
  section: string;
  /** The heading nearest above the question when it sits below the top one, label first ("2.2 Claims Submission"), so the list can say where a writer is. */
  subsection?: string | null;
  /** Latest version's status, or null when nothing is drafted. */
  status: string | null;
  version: number | null;
  flags: Array<{ kind: string; verdict: string }>;
  /** Who writes it: `requirements.proposed_domain_owner_id`, a person id or the actor's own id. */
  owner_id: string | null;
  owner_name: string | null;
  mine: boolean;
  /** A blocked or contradicting claim on the latest version. */
  flagged: boolean;
  /** Place in the review queue, riskiest first (`byRisk`); null when not waiting on review. */
  risk_rank: number | null;
  /** D-222: a File upload question's slot, filled when an exhibit is tied; null for any other question. */
  slot?: "empty" | "filled" | null;
}


export function filterOf(row: Pick<AnswerRow, "status" | "slot">): "todraft" | "review" | "approved" {
  // D-222, D-480: a question whose slot is filled is done (state "approved", shown as Done); an empty File upload slot is still to draft.
  if (row.slot) return row.slot === "filled" ? "approved" : "todraft";
  if (!row.status || row.status === "not_started") return "todraft";
  return isApprovedStatus(row.status) ? "approved" : "review";
}

export function matchesFilter(row: Pick<AnswerRow, "status" | "slot" | "mine" | "flagged" | "label" | "text">, filter: AnswerFilter, q = ""): boolean {
  const state = filterOf(row);
  if (filter === "mine" && !(row.mine && state !== "approved")) return false;
  if (filter === "flagged" && !row.flagged) return false;
  if ((filter === "todraft" || filter === "review" || filter === "approved") && state !== filter) return false;
  if (!q) return true;
  const needle = q.toLowerCase();
  return row.label.toLowerCase().includes(needle) || row.text.toLowerCase().includes(needle);
}
