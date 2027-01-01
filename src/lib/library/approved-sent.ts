import { and, eq, inArray } from "drizzle-orm";
import { policy } from "@/config/policy";
import type { Db } from "@/lib/domain/db";
import { content_items, shipped_answers } from "@/lib/domain/schema";
import { count, plural } from "@/lib/format/count";
import { FOLD_LEXICAL } from "@/lib/retrieve/refine";
import { qualityFlags } from "@/lib/retrieve/refine-checks";
import { bulkTrustDecision, newBatchId } from "./bulk";
import { asSentCondition, sentLabel } from "./add-trust";
import { issuerNamedIn } from "@/lib/rfp/client-name";
import { decideCandidate, libraryInbox } from "./inbox";

/**
 * D-380. A proposal TSI approved before it was sent (for BFS, the CEO signed it off), added from the
 * Library with "TSI approved this proposal before it was sent" selected. The person who presses it
 * records the approval under their own name; Signet and the AI never approve.
 *
 * Each piece of the bid (D-254 split, D-152 match) goes this way:
 * - new to the library, or a newer wording of an entry: taken from From RFPs as a new entry or the
 *   entry's next version (the Inbox's own `decideCandidate`), then approved;
 * - the same words as an entry: that entry is approved, unless it is approved already;
 * - an older wording: nothing.
 * A piece the Inbox flags for a claim, or whose question or answer names the buyer (D-226), stays in
 * From RFPs. A newer wording that only the middle band matches, without the fact checker's read,
 * becomes its own entry rather than the next version: it may be a different answer. Only the pieces this upload read are touched (`piece_ids`), never an
 * earlier file sent to the same buyer on the same day. With bulk approval off (`bulk_approve_max` 0)
 * nothing is approved: the upload refuses first.
 *
 * The approval is the Library's own bulk decision (`bulkTrustDecision`, "Approve with conditions"),
 * not a copy, so the same holds apply: an entry the cleanup checks or the before-approve checks
 * flag (a blocked claim, the certifications check, a contradicted figure, folded or out of date) is
 * left unapproved for a person on its own page. "Approved as sent" proves TSI sent the words, not that
 * every fact in them is still true; those checks are what stand between the two.
 */

const APPROVED = new Set(["approved_trusted", "approved_with_conditions"]);
/** Trust no person has decided: the only existing entries the press approves. */
const OPEN = new Set(["imported_unreviewed", "review_needed", "stale"]);

export interface ApprovedSentReport {
  /** Entries approved now: new ones, next versions, and existing entries with the same words. */
  approved: number;
  /** Of those, existing entries whose words TSI sent unchanged. */
  existing_approved: number;
  /** Existing entries with the same words that were approved already. */
  existing_already: number;
  /** Existing entries with the same words that a person decided otherwise (for example one bid only): kept as decided. */
  existing_kept: number;
  /** New pieces already in the library in nearly the same words, so nothing was added for them. */
  near_same: number;
  /** New pieces the Inbox leaves out because they are too short or have no real answer. */
  too_short: number;
  /** Entries the checks held for a person, with why, in plain words. */
  held: Array<{ id: string; title: string; why: string }>;
  /** Pieces left in From RFPs: a flagged claim, or a question that names the buyer. */
  waiting: number;
  /** The bulk decisions made, so Undo takes them all back. */
  batch_ids: string[];
}

/** Whether approving on upload can run at all: it is a bulk approval, so it follows the bulk switch. */
export const approvingOnUploadIsOn = () => policy.library.bulk_approve_max.value > 0;

export function approveSentProposal(
  db: Db,
  input: { bid_key: string; buyer: string; sent_on: string; actor_id: string; /** The shipped pieces this upload read. */ piece_ids: readonly string[]; via?: "app" | "ask" },
): ApprovedSentReport {
  const report: ApprovedSentReport = { approved: 0, existing_approved: 0, existing_already: 0, existing_kept: 0, near_same: 0, too_short: 0, held: [], waiting: 0, batch_ids: [] };
  const max = policy.library.bulk_approve_max.value;
  if (max <= 0 || !input.piece_ids.length) return report;
  const rows = db
    .select()
    .from(shipped_answers)
    .where(and(eq(shipped_answers.bid_key, input.bid_key), inArray(shipped_answers.shipped_answer_id, [...input.piece_ids])))
    .all();
  if (!rows.length) return report;

  // Read before the Inbox decisions below turn their pieces into "same".
  const sameIds = [...new Set(rows.filter((r) => r.match === "same" && r.content_item_id).map((r) => r.content_item_id!))];
  const pieceIds = new Set(rows.map((r) => `shipped_answer:${r.shipped_answer_id}`));
  // A bulk act with nobody looking at each answer: every match is read against the library as it is now.
  const offered = libraryInbox(db, { fresh: true }).open.filter((c) => pieceIds.has(c.id));
  // A new piece the Inbox does not offer is at the fold line with an entry: nearly its words already (D-254).
  const offeredIds = new Set(offered.map((c) => c.id));
  // Code SHOULD (D-380): the Inbox also leaves out pieces too short to be an answer; those are not "nearly the same".
  const notOffered = rows.filter((r) => (r.match === "new" || r.match === "newer") && !offeredIds.has(`shipped_answer:${r.shipped_answer_id}`));
  report.too_short = notOffered.filter((r) => qualityFlags(r.answer_text).length > 0).length;
  report.near_same = notOffered.length - report.too_short;

  const taken = new Set<string>();
  const addedApproved = new Set<string>();
  const batch_id = newBatchId();
  for (const c of offered) {
    if (c.flags.length || c.names_client || issuerNamedIn(input.buyer, c.question)) {
      report.waiting++;
      continue;
    }
    // A middle-band match the fact checker has not read may be a different answer, so it never
    // overwrites that entry: it becomes its own entry, and the cleanup's fold check pairs the two later.
    const unread = !!c.match && c.match.similarity < FOLD_LEXICAL && c.match.same == null;
    const update = c.kind === "revise" && !!c.match && !unread;
    const r = decideCandidate(db, { candidate_id: c.id, decision: update ? { as: "update" } : { as: "new", trust: "approve_as_sent" }, actor_id: input.actor_id, via: input.via, batch_id, pressed: true });
    if (!r.ok || !r.content_item_id) {
      report.waiting++;
      continue;
    }
    if (update) taken.add(r.content_item_id);
    else if (r.approved) addedApproved.add(r.content_item_id);
    else if (r.held) report.held.push({ id: r.content_item_id, title: c.question, why: r.held });
  }
  if (addedApproved.size) report.batch_ids.push(batch_id);

  const trust = (id: string) => db.select({ t: content_items.trust_status }).from(content_items).where(eq(content_items.content_item_id, id)).get()?.t ?? null;
  const existing = sameIds.filter((id) => !taken.has(id));
  const already = existing.filter((id) => APPROVED.has(trust(id) ?? ""));
  report.existing_already = already.length;
  // Only an entry nobody has decided yet: a person's own call (one bid only, reference only, rejected, archived) stands.
  const existingToApprove = new Set(existing.filter((id) => OPEN.has(trust(id) ?? "")));
  report.existing_kept = existing.filter((id) => !already.includes(id) && !existingToApprove.has(id)).length;
  // A next version of an approved entry keeps its approval only when the person approves the new words (D-226).
  report.approved += addedApproved.size;
  const ids = [...taken, ...existingToApprove];
  if (!ids.length) return report;

  const conditions = asSentCondition(input.buyer, sentLabel(input.sent_on));
  for (let i = 0; i < ids.length; i += max) {
    const chunk = ids.slice(i, i + max);
    const r = bulkTrustDecision(db, { ids: chunk, choice: "approve_conditions", conditions, actor_id: input.actor_id });
    if (r.ok) report.batch_ids.push(r.batch_id);
    // Nothing changed in a refused chunk: each entry in it was held by the checks, with why.
    report.held.push(...(r.held ?? []));
  }
  const heldIds = new Set(report.held.map((h) => h.id));
  for (const id of ids) {
    if (heldIds.has(id) || !APPROVED.has(trust(id) ?? "")) continue;
    report.approved++;
    if (existingToApprove.has(id)) report.existing_approved++;
  }
  return report;
}

/** The result as one sentence and a short list (Design, D-380). The held entries are named beside it, by `heldShown`. */
export function approvedSentLines(read: number, buyer: string, sent_on: string, r: ApprovedSentReport): { head: string; lines: string[] } {
  // Design SHOULD (D-380): a line whose count is 0 is left out.
  const existing = (n: number, rest: string) => (n ? `${n} existing ${plural(n, "answer", "answers")} ${rest}` : null);
  const lines = [
    r.approved - r.existing_approved ? `${count(r.approved - r.existing_approved, "answer")} approved under your name as sent on ${sentLabel(sent_on)}` : null,
    existing(r.existing_approved, "approved now"),
    existing(r.existing_already, `${plural(r.existing_already, "was", "were")} already approved`),
    existing(r.existing_kept, "kept as a person decided"),
    r.held.length ? `${count(r.held.length, "entry", "entries")} not approved, because the checks flagged ${plural(r.held.length, "it", "them")}` : null,
    r.waiting ? `${count(r.waiting, "answer")} ${plural(r.waiting, "waits", "wait")} in From RFPs for a person` : null,
    r.near_same ? `${count(r.near_same, "answer")} ${plural(r.near_same, "is", "are")} already in the library in nearly the same words, so nothing was added` : null,
    r.too_short ? `${count(r.too_short, "answer")} ${plural(r.too_short, "was", "were")} too short to add` : null,
  ].filter((l): l is string => !!l);
  return { head: `${count(read, "answer")} found in the proposal to ${buyer}.`, lines };
}

/** Up to five held entries to name, each with why, and how many more (Design MUST, D-380). */
export const HELD_SHOWN = 5;
export function heldShown(held: ApprovedSentReport["held"]): { shown: ApprovedSentReport["held"]; more: number } {
  return { shown: held.slice(0, HELD_SHOWN), more: Math.max(0, held.length - HELD_SHOWN) };
}
