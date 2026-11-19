import { sql } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { listStates } from "@/lib/extract/list-confirm";
import { unsureOf } from "@/lib/extract/read-scope";
import { buyerQaCounts } from "./buyer-questions";

/**
 * Upload-to-draft P2b: the one number for Lite Start. The Start tab, the Start title and Today read it here, so the
 * three cannot disagree (Design MUST), and the number is what Start lists for a person: rows Signet is unsure of
 * (read-scope.ts, as Start's cards count them) and questions for the buyer drafted but not sent. Open gates join it with
 * Start's gates card (P2b-2), never before, so the number never counts what the page does not show.
 *
 * Speed (Code M1): the bar sits in the RFP layout, which renders on every RFP page, and `listStates` reads every read and
 * row of the RFP. So the count is kept until the RFP changes: its key is a few indexed aggregates (the RFP's newest event,
 * newest read, and how many rows, gates and buyer questions it has). Every act that changes what is counted writes an
 * event or one of those rows. Draft, Sign-off and Send get no count until theirs is shown to be as cheap.
 */
export interface StartCount {
  unsure: number;
  /** Questions for the buyer drafted but not sent. */
  buyer: number;
  total: number;
}

export function startCount(db: Db, rfp_id: string): StartCount {
  const key = changeKey(db, rfp_id);
  const memo = memos.get(db) ?? new Map<string, { key: string; count: StartCount }>();
  memos.set(db, memo);
  const hit = memo.get(rfp_id);
  if (hit && hit.key === key) return hit.count;
  const count = countNow(db, rfp_id);
  memo.set(rfp_id, { key, count });
  return count;
}

const memos = new WeakMap<Db, Map<string, { key: string; count: StartCount }>>();

/** The count read fresh, with no memo: what `startCount` keeps. */
export function countNow(db: Db, rfp_id: string): StartCount {
  const unsure = listStates(db, rfp_id).reduce((n, s) => n + unsureOf(s), 0);
  const buyer = buyerQaCounts(db, rfp_id).drafts;
  return { unsure, buyer, total: unsure + buyer };
}

/** What changes when anything Start counts changes; each part is an indexed read on the RFP. */
function changeKey(db: Db, rfp_id: string): string {
  const r = db.get<{ ev: number | null; reads: number | null; rows: number; gates: number; asks: number }>(sql`select
    (select max(sequence) from workflow_events where rfp_id = ${rfp_id}) as ev,
    (select max(rowid) from requirement_reads where rfp_id = ${rfp_id}) as reads,
    (select count(*) from requirements where rfp_id = ${rfp_id}) as rows,
    (select count(*) from requirement_gates where rfp_id = ${rfp_id}) as gates,
    (select count(*) from buyer_questions where rfp_id = ${rfp_id}) as asks`);
  return `${r.ev}:${r.reads}:${r.rows}:${r.gates}:${r.asks}`;
}
