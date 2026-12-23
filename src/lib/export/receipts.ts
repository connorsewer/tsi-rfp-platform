import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import type { Tx } from "@/lib/domain/tx";
import { submission_receipts } from "@/lib/domain/schema";

/**
 * D-572: the one way to read or write submission receipts. A receipt taken back keeps its row
 * (`withdrawn_at`), and every reader here leaves it out, so it reads as never recorded. Only
 * `withdrawnReceipts` names the taken-back ones, for the Receipt card's line. receipts.guard.test.ts
 * fails on any other file that names the table.
 */
export type Receipt = typeof submission_receipts.$inferSelect;
type ReceiptInsert = typeof submission_receipts.$inferInsert;

const live = isNull(submission_receipts.withdrawn_at);

/** The RFPs with a live receipt, as a subquery for raw SQL: `rfp_id in ${rfpsWithLiveReceipt}`. */
export const rfpsWithLiveReceipt = sql`(select rfp_id from submission_receipts where withdrawn_at is null)`;

/** Live receipts, newest first unless `order` says oldest. */
export function liveReceipts(db: Db | Tx, opts: { rfp_id?: string; rfp_ids?: readonly string[]; since?: string; order?: "newest" | "oldest" } = {}): Receipt[] {
  if (opts.rfp_ids && !opts.rfp_ids.length) return [];
  return db
    .select()
    .from(submission_receipts)
    .where(
      and(
        live,
        opts.rfp_id ? eq(submission_receipts.rfp_id, opts.rfp_id) : undefined,
        opts.rfp_ids ? inArray(submission_receipts.rfp_id, [...opts.rfp_ids]) : undefined,
        opts.since ? gte(submission_receipts.submitted_at, opts.since) : undefined,
      ),
    )
    .orderBy(opts.order === "oldest" ? asc(submission_receipts.submitted_at) : desc(submission_receipts.submitted_at))
    .all();
}

/** The RFP's newest live receipt. */
export function latestLiveReceipt(db: Db | Tx, rfp_id: string): Receipt | undefined {
  return liveReceipts(db, { rfp_id })[0];
}

export const latestLiveReceipts = (db: Db | Tx, rfp_ids: readonly string[]): Map<string, Receipt> =>
  new Map(liveReceipts(db, { rfp_ids }).reverse().map((r) => [r.rfp_id, r] as const));

/** Whether a live receipt names this answer: it went out. */
export function answerWentOut(db: Db | Tx, response_item_id: string): boolean {
  return !!db
    .select({ id: submission_receipts.submission_receipt_id })
    .from(submission_receipts)
    .where(and(live, sql`exists (select 1 from json_each(${submission_receipts.shipped_response_item_ids}) where value = ${response_item_id})`))
    .get();
}

/** The RFP's taken-back receipts, newest taken back first. */
export function withdrawnReceipts(db: Db | Tx, rfp_id: string): Receipt[] {
  return db
    .select()
    .from(submission_receipts)
    .where(and(eq(submission_receipts.rfp_id, rfp_id), isNotNull(submission_receipts.withdrawn_at)))
    .orderBy(desc(submission_receipts.withdrawn_at))
    .all();
}

/** One receipt by id, live or taken back. */
export function receiptById(db: Db | Tx, submission_receipt_id: string): Receipt | undefined {
  return db.select().from(submission_receipts).where(eq(submission_receipts.submission_receipt_id, submission_receipt_id)).get();
}

export function insertReceipt(db: Db | Tx, values: ReceiptInsert): Receipt {
  return db.insert(submission_receipts).values(values).returning().get();
}

/** Takes a live receipt back. False when it was already taken back. */
export function withdrawReceipt(db: Db | Tx, submission_receipt_id: string, by: string, at: string): boolean {
  return (
    db
      .update(submission_receipts)
      .set({ withdrawn_at: at, withdrawn_by: by })
      .where(and(eq(submission_receipts.submission_receipt_id, submission_receipt_id), live))
      .run().changes > 0
  );
}

/** Puts a taken-back receipt back, the same record with its evidence. False when it is live. */
export function restoreReceipt(db: Db | Tx, submission_receipt_id: string): boolean {
  return (
    db
      .update(submission_receipts)
      .set({ withdrawn_at: null, withdrawn_by: null })
      .where(and(eq(submission_receipts.submission_receipt_id, submission_receipt_id), isNotNull(submission_receipts.withdrawn_at)))
      .run().changes > 0
  );
}
