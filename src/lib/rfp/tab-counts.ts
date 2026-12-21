import { sql } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { listStates } from "@/lib/extract/list-confirm";
import { openGateCount } from "@/lib/extract/gate-suggested";
import { unsureOf } from "@/lib/extract/read-scope";
import { buyerQaCounts } from "./buyer-questions";
import { CLOSED_STATES } from "./lifecycle";
import { count } from "@/lib/format/count";

/**
 * Upload-to-draft P2b: the one number for Lite Start. The Start tab, the Start title and Today read it here, so the
 * three cannot disagree (Design MUST), and the number is what Start lists for a person: rows Signet is unsure of
 * (read-scope.ts, as Start's cards count them), open gates (P2b-2's card: Signet's suggestions too, since each still waits
 * on a person's press, and the tab drops by them after it), and questions for the buyer drafted but not sent.
 *
 * Speed (Code M1): the bar sits in the RFP layout, which renders on every RFP page, and `listStates` reads every read and
 * row of the RFP. So the count is kept until the RFP changes: its key is a few indexed aggregates (the RFP's newest event,
 * newest read, and how many rows, gates and buyer questions it has). Every act that changes what is counted writes an
 * event or one of those rows. Draft, Sign-off and Send get no count until theirs is shown to be as cheap; Today reads
 * this for every open RFP (about 17 ms each, once per process), so a heavy count must never join it in that loop.
 * A closed RFP counts 0 here, so the tab, the title and Today agree on it too.
 */
export interface StartCount {
  unsure: number;
  /** Gates not decided yet, the ones Signet suggested as met included (Start's gates card). A gate marked Not a gate is decided. */
  gates: number;
  /** Questions for the buyer drafted but not sent. */
  buyer: number;
  total: number;
}

export function startCount(db: Db, rfp_id: string, known?: { unsure: number }): StartCount {
  const { key, closed } = changeKey(db, rfp_id);
  if (closed) return NONE;
  const memo = memos.get(db) ?? new Map<string, { key: string; count: StartCount }>();
  memos.set(db, memo);
  const hit = memo.get(rfp_id);
  if (hit && hit.key === key) return hit.count;
  const count = countNow(db, rfp_id, known);
  memo.set(rfp_id, { key, count });
  return count;
}

const NONE: StartCount = { unsure: 0, gates: 0, buyer: 0, total: 0 };
const memos = new WeakMap<Db, Map<string, { key: string; count: StartCount }>>();

/** The count read fresh, with no memo: what `startCount` keeps. `known.unsure` spares a caller that already summed the
 * read-scope states (the Start page) a second `listStates`. */
export function countNow(db: Db, rfp_id: string, known?: { unsure: number }): StartCount {
  const unsure = known?.unsure ?? listStates(db, rfp_id).reduce((n, s) => n + unsureOf(s), 0);
  const gates = openGateCount(db, rfp_id);
  const buyer = buyerQaCounts(db, rfp_id).drafts;
  return { unsure, gates, buyer, total: unsure + gates + buyer };
}

/** What changes when anything Start counts changes; each part is an indexed read on the RFP. */
function changeKey(db: Db, rfp_id: string): { key: string; closed: boolean } {
  const r = db.get<{ state: string | null; ev: number | null; reads: number | null; rows: number; gates: number; asks: number }>(sql`select
    (select lifecycle_state from rfp_opportunities where rfp_id = ${rfp_id}) as state,
    (select max(sequence) from workflow_events where rfp_id = ${rfp_id}) as ev,
    (select max(rowid) from requirement_reads where rfp_id = ${rfp_id}) as reads,
    (select count(*) from requirements where rfp_id = ${rfp_id}) as rows,
    (select count(*) from requirement_gates where rfp_id = ${rfp_id}) as gates,
    (select count(*) from buyer_questions where rfp_id = ${rfp_id}) as asks`);
  return { key: `${r.ev}:${r.reads}:${r.rows}:${r.gates}:${r.asks}`, closed: r.state !== null && CLOSED_STATES.has(r.state) };
}

/**
 * D-581: Start's heading names what it counts, so it does not read like the header's open-work count. One
 * kind says its own noun; mixed kinds say the total and each part.
 */
export function needsHeading(n: StartCount): string {
  if (n.total === 0) return "Nothing on Start needs you now.";
  const parts = [
    n.gates ? count(n.gates, "requirement") : null,
    n.unsure ? count(n.unsure, "unsure row") : null,
    n.buyer ? count(n.buyer, "buyer question") : null,
  ].filter((p): p is string => !!p);
  const total = n.total.toLocaleString("en-US");
  // Buyer questions are sent, not checked, so a mix that holds them says both.
  if (parts.length > 1) return `${total} to ${n.buyer ? "check or send" : "check"}: ${parts.join(", ")}.`;
  if (n.gates) return `${parts[0]} to check.`;
  if (n.unsure) return `${parts[0]} to check.`;
  return `${parts[0]} to send.`;
}
