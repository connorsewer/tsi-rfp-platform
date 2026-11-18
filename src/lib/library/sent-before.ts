import { and, eq, gte, inArray, isNull, or, sql } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { content_items, response_items, rfp_opportunities, shipped_answers } from "@/lib/domain/schema";
import { states, WENT_OUT_STATES } from "@/lib/rfp/lifecycle";
import { notPractice } from "@/lib/tour/practice-scope";
import { beforeApproveMany } from "./before-approve";
import { approvalHoldFrom, cleanupFlags } from "./cleanup";
import { lastAppEdits, SAME_SHARE, wordingShare } from "./shipped";
import { APPROVED_STATUSES } from "@/lib/review/approved";

/**
 * D-378. Sent before: an entry nobody has reviewed yet that TSI sent word for word in recent bids. It is
 * evidence a person can confirm, never an approval: the trust status stays as it is, nothing is written, and
 * it is read from the bid records each time. Use proves TSI sent the words, not that they are still true, so
 * an entry the checks flag (a fact the facts list disagrees with, a blocked claim, an out-of-date read, a
 * conflict, a duplicate, no real answer, one client's wording) never gets it.
 *
 * A bid counts when, inside the window:
 *  - a shipped proposal repeats the entry's words (`shipped_answers.match` "same", D-152); or
 *  - an RFP sent from Signet has an approved or final answer that cites the entry and holds its words
 *    (at least `SAME_SHARE` of the entry's wording is in the answer).
 * A bid from before a person last changed the entry's words no longer proves the words it has now.
 */

/** Bids an entry needs inside the window. */
export const SENT_BEFORE_BIDS = 2;
/** How far back a bid counts, in months. */
export const SENT_BEFORE_MONTHS = 12;
/** Only entries nobody has decided on. A sent-back, stale or approved entry has a person's word already. */
const ELIGIBLE_TRUST = "imported_unreviewed";

export interface SentBefore {
  /** Distinct bids inside the window that sent the entry's current words. */
  bids: number;
  /** When the latest of them went (YYYY-MM-DD). */
  last: string;
  /** Each of those bids, latest first: an RFP id, or `download:<bid_key>` for a proposal from the download. */
  went: Array<{ bid: string; at: string }>;
}

/** The first day inside the window (YYYY-MM-DD). */
export function sentBeforeSince(now = new Date()): string {
  const d = new Date(now);
  d.setUTCMonth(d.getUTCMonth() - SENT_BEFORE_MONTHS);
  return d.toISOString().slice(0, 10);
}

/** Entries that are Sent before, with their evidence. `ids` narrows the read to those entries (a rerank's candidates). */
export function sentBefore(db: Db, opts: { ids?: readonly string[]; now?: Date } = {}): Map<string, SentBefore> {
  const out = new Map<string, SentBefore>();
  if (opts.ids && !opts.ids.length) return out;
  const since = sentBeforeSince(opts.now);
  const only = opts.ids ? [...new Set(opts.ids)] : null;

  const read = db
    .select({
      id: content_items.content_item_id,
      body: content_items.content_text_or_reference,
      metadata: content_items.metadata,
      last_reviewed_at: content_items.last_reviewed_at,
      content_hash: content_items.content_hash,
    })
    .from(content_items)
    .where(and(eq(content_items.trust_status, ELIGIBLE_TRUST), only ? inArray(content_items.content_item_id, only) : undefined))
    .all();
  // The registry's certifications row, as the Library's Before approving panel reads it.
  const checks = beforeApproveMany(db, read.map((e) => ({ content_item_id: e.id, content_text_or_reference: e.body, metadata: e.metadata, last_reviewed_at: e.last_reviewed_at, content_hash: e.content_hash })));
  const entries = read.filter((e) => {
    const flags = cleanupFlags({ metadata: e.metadata as Record<string, unknown> | null, last_reviewed_at: e.last_reviewed_at, content_hash: e.content_hash });
    return !approvalHoldFrom(flags) && !flags.includes("one_client") && !checks.get(e.id)?.blocking;
  });
  if (!entries.length) return out;
  const byId = new Map(entries.map((e) => [e.id, e] as const));
  const ids = [...byId.keys()];
  const edited = lastAppEdits(db, ids);

  // Per entry: bid -> the day it went.
  const bids = new Map<string, Map<string, string>>();
  const add = (item: string, bid: string, at: string) => {
    if (at < since) return;
    // Days only, so an edit on the day of a bid is taken to come after it.
    const changed = edited.get(item)?.slice(0, 10);
    if (changed && changed >= at) return;
    const per = bids.get(item) ?? new Map<string, string>();
    if ((per.get(bid) ?? "") < at) per.set(bid, at);
    bids.set(item, per);
  };

  for (const r of db
    .select({ item: shipped_answers.content_item_id, bid: shipped_answers.bid_key, rfp: shipped_answers.rfp_id, at: shipped_answers.shipped_on })
    .from(shipped_answers)
    .where(
      and(
        eq(shipped_answers.match, "same"),
        gte(shipped_answers.shipped_on, since),
        or(isNull(shipped_answers.rfp_id), notPractice(shipped_answers.rfp_id)),
        only ? inArray(shipped_answers.content_item_id, ids) : undefined,
      ),
    )
    .all()) {
    // A matched bid counts once, whether it came from the download or the app (as `bidsByEntry` counts it).
    if (r.item && byId.has(r.item)) add(r.item, r.rfp ?? `download:${r.bid}`, r.at.slice(0, 10));
  }

  for (const r of db
    .select({ rfp: rfp_opportunities.rfp_id, due: rfp_opportunities.submission_deadline, created: rfp_opportunities.created_at, sources: response_items.source_content_item_ids, text: response_items.response_text })
    .from(response_items)
    .innerJoin(rfp_opportunities, eq(rfp_opportunities.rfp_id, response_items.rfp_id))
    .where(
      and(
        inArray(rfp_opportunities.lifecycle_state, states(WENT_OUT_STATES)),
        notPractice(rfp_opportunities.rfp_id),
        inArray(response_items.status, [...APPROVED_STATUSES]),
        // Only answers that cite one of the entries read here (a rerank reads about 20).
        only ? sql`exists (select 1 from json_each(${response_items.source_content_item_ids}) where value in (${sql.join(ids.map((id) => sql`${id}`), sql`, `)}))` : undefined,
      ),
    )
    .all()) {
    const at = (r.due ?? r.created).slice(0, 10);
    for (const item of r.sources ?? []) {
      const e = byId.get(item);
      if (e && wordingShare(e.body, r.text) >= SAME_SHARE) add(item, r.rfp, at);
    }
  }

  for (const [item, per] of bids) {
    if (per.size < SENT_BEFORE_BIDS) continue;
    const went = [...per].map(([bid, at]) => ({ bid, at })).sort((a, b) => b.at.localeCompare(a.at) || a.bid.localeCompare(b.bid));
    out.set(item, { bids: per.size, last: went[0].at, went });
  }
  return out;
}
