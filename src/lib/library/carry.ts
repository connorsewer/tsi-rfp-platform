import { and, eq, gte, inArray, isNull, or, gt } from "drizzle-orm";
import { policy } from "@/config/policy";
import type { Db } from "@/lib/domain/db";
import { accounts, content_item_versions, content_items, domain_owners, requirements, response_items, rfp_opportunities, submission_receipts } from "@/lib/domain/schema";
import { APPROVED_TRUST } from "@/lib/domain/trust-sets";
import { promoteContentItem } from "@/lib/domain/trust";
import { citedOrder, stripMarkers } from "@/lib/export/word-tags";
import { jaccard, shingles } from "@/lib/retrieve/refine-similarity";
import { notPractice } from "@/lib/tour/practice-scope";
import { notDuplicate } from "@/lib/rfp/duplicates";
import { approvalConditions } from "./entry-acts";
import { CONDITIONS_PREFIX } from "./trust-decision";

/**
 * D-226. Approved once, approved. A person's approval of an answer on an RFP counts for the
 * library when that person is someone the library trusts for the entry: its owner, an owner of
 * one of its subject areas, or a super admin. The approval stays theirs (AGENTS.md rule 12): the
 * ledger row names them and the RFP answer they approved.
 *
 * This step: an answer sent with an approved entry's words unchanged counts as that entry's
 * recheck. The review date is restamped under the approver's name, so the entry leaves the
 * recheck queue (D-023) until its next turn.
 *
 * When it happens is policy (`library.carry_rfp_approvals`): when the package goes out (the
 * versions the submission receipt names), or as soon as the answer is approved. Approvals and
 * receipts from before `CARRY_STARTS` are left as they are.
 */

export const CARRY_STARTS = "2026-10-16";

export type CarryWhen = "package_out" | "approved";

/** At or above this word overlap an answer is the entry's own words (the refine pass's fold line, D-027). */
const SAME_WORDS = 0.85;

const OWNER_ROLES = ["primary", "backup", "approver"] as const;

export const carryWhen = (): CarryWhen => (policy.library.carry_rfp_approvals.value === "approved" ? "approved" : "package_out");

type Entry = typeof content_items.$inferSelect;

/** Whether this person's approval on an RFP counts as a library approval of the entry. */
export function trustedFor(db: Db, actor_id: string, entry: Pick<Entry, "owner_id" | "domain_tags">, now: string = new Date().toISOString()): boolean {
  const account = db.select().from(accounts).where(eq(accounts.actor_id, actor_id)).get();
  if (!account || account.turned_off_at) return false;
  if (account.role === "super_admin") return true;
  if (entry.owner_id && entry.owner_id === account.person_id) return true;
  if (!entry.domain_tags.length) return false;
  const owns = db
    .select({ id: domain_owners.domain_owner_id })
    .from(domain_owners)
    .where(
      and(
        eq(domain_owners.person_id, account.person_id),
        inArray(domain_owners.domain, entry.domain_tags),
        inArray(domain_owners.role_type, [...OWNER_ROLES]),
        or(isNull(domain_owners.effective_to), gt(domain_owners.effective_to, now)),
      ),
    )
    .get();
  return !!owns;
}

export interface CarryReport {
  /** Answers looked at. */
  answers: number;
  /** Entries whose review was restamped. */
  rechecked: Array<{ content_item_id: string; response_item_id: string; actor_id: string }>;
}

type Answer = { r: typeof response_items.$inferSelect; rfp_name: string; label: string };

/** The answers whose approval is due to reach the library under the current setting. */
function dueAnswers(db: Db, opts: { response_item_ids?: string[]; rfp_id?: string }): Answer[] {
  let ids: string[];
  const byReceipt = carryWhen() === "package_out" || !!opts.rfp_id;
  if (byReceipt) {
    const receipts = db
      .select({ ids: submission_receipts.shipped_response_item_ids })
      .from(submission_receipts)
      .where(and(gte(submission_receipts.submitted_at, CARRY_STARTS), opts.rfp_id ? eq(submission_receipts.rfp_id, opts.rfp_id) : undefined))
      .all();
    ids = receipts.flatMap((x) => x.ids);
    if (opts.response_item_ids) {
      const wanted = new Set(opts.response_item_ids);
      ids = ids.filter((id) => wanted.has(id));
    }
  } else {
    ids =
      opts.response_item_ids ??
      db
        .select({ id: response_items.response_item_id })
        .from(response_items)
        .where(and(eq(response_items.status, "approved"), gte(response_items.owner_approved_at, CARRY_STARTS)))
        .all()
        .map((x) => x.id);
  }
  if (!ids.length) return [];
  return db
    .select({ r: response_items, rfp_name: rfp_opportunities.rfp_name, source_label: requirements.source_label, ordinal: requirements.ordinal })
    .from(response_items)
    .innerJoin(requirements, eq(requirements.requirement_id, response_items.requirement_id))
    .innerJoin(rfp_opportunities, eq(rfp_opportunities.rfp_id, response_items.rfp_id))
    // D-132, D-145: a practice RFP's or a duplicate's approvals never reach the library.
    .where(and(inArray(response_items.response_item_id, [...new Set(ids)]), notPractice(response_items.rfp_id), notDuplicate(response_items.rfp_id)))
    .all()
    // The receipt's date is the cut-off when the package going out is what counts; else the approval's.
    .filter(({ r }) => (r.status === "approved" || r.status === "final") && !!r.owner_approved_by && !!r.owner_approved_at && (byReceipt || r.owner_approved_at >= CARRY_STARTS))
    .map(({ r, rfp_name, source_label, ordinal }) => ({ r, rfp_name, label: source_label ?? `#${ordinal + 1}` }));
}

/** Whether anyone saved a version of the entry after this time. */
function editedSince(db: Db, content_item_id: string, at: string): boolean {
  return !!db
    .select({ v: content_item_versions.version })
    .from(content_item_versions)
    .where(and(eq(content_item_versions.content_item_id, content_item_id), gt(content_item_versions.created_at, at)))
    .get();
}

/**
 * Carries the due approvals to the library. Safe to run again: an entry reviewed after the
 * approval (by this or by a person) is skipped.
 */
export function carryApprovals(db: Db, opts: { response_item_ids?: string[]; rfp_id?: string } = {}): CarryReport {
  const answers = dueAnswers(db, opts);
  const report: CarryReport = { answers: answers.length, rechecked: [] };
  for (const { r, rfp_name, label } of answers) {
    const actor_id = r.owner_approved_by!;
    const approved_at = r.owner_approved_at!;
    const cited = [...new Set([...r.source_content_item_ids, ...citedOrder(r.response_text)])];
    if (!cited.length) continue;
    const words = shingles(stripMarkers(r.response_text));
    const entries = db.select().from(content_items).where(inArray(content_items.content_item_id, cited)).all();
    for (const e of entries) {
      if (!(APPROVED_TRUST as readonly string[]).includes(e.trust_status) || e.content_type === "attachment") continue;
      // An expert's "can't support" waits for a person's own decision on the entry.
      if ((e.metadata as Record<string, unknown> | null)?.expert_hold) continue;
      if (e.last_reviewed_at && e.last_reviewed_at >= approved_at) continue;
      // The approver vouched for the words as they stood; an entry edited since waits for a person.
      if (editedSince(db, e.content_item_id, approved_at)) continue;
      if (jaccard(words, shingles(e.content_text_or_reference)) < SAME_WORDS) continue;
      if (!trustedFor(db, actor_id, e)) continue;
      const conditions = e.trust_status === "approved_with_conditions" ? approvalConditions(db, e.content_item_id) : null;
      const note = [`Sent unchanged as ${label} in ${rfp_name}, approved there by this person. That counts as this entry's recheck.`, conditions ? `${CONDITIONS_PREFIX}${conditions}` : null]
        .filter(Boolean)
        .join("\n");
      promoteContentItem(db, { content_item_id: e.content_item_id, to: e.trust_status, actor_id, note, correlation_id: `library-carry-${r.response_item_id}` });
      report.rechecked.push({ content_item_id: e.content_item_id, response_item_id: r.response_item_id, actor_id });
    }
  }
  return report;
}

/** For the write paths: carrying never stops an approval or a receipt from saving. */
export function carryQuietly(db: Db, opts: { response_item_ids?: string[]; rfp_id?: string }, onError: (err: unknown) => void): void {
  try {
    carryApprovals(db, opts);
  } catch (err) {
    onError(err);
  }
}
