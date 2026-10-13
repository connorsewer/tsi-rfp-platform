import type { Db } from "@/lib/domain/db";
import type { Entity, LineOfBusiness } from "@/lib/domain/enums";
import { rawClient } from "@/lib/retrieve/fts";
import { notPracticeRaw } from "@/lib/tour/practice-scope";
import { clientKey } from "@/lib/write/last-time";

/**
 * D-154 (knowledge base plan step 4, the routed questions). Portfolio and counting questions over
 * what TSI actually sent ("which utilities bids asked about TCPA?", "everything we told Denver
 * Health"). Search returns its top hits and silently drops the rest, so these read every shipped
 * piece (`shipped_answers`, D-152) with plain filters and count what matches. No model call.
 */

export interface PastBidFilters {
  /** Words that must all appear in the buyer's question or TSI's answer (case-insensitive). */
  words?: string;
  /** Part of the buyer's name. */
  buyer?: string;
  entity?: Entity;
  line_of_business?: LineOfBusiness;
  /** YYYY-MM-DD, inclusive. */
  since?: string;
  until?: string;
  /** D-132: leave out pieces from every practice RFP, as an outside agent reads (`agent/ops.ts`). */
  noPractice?: boolean;
}

export interface PastBid {
  bid_key: string;
  buyer: string;
  entity: string | null;
  line_of_business: string | null;
  shipped_on: string;
  /** The CRM's outcome when the bid is matched to its record, else null. */
  outcome: string | null;
  /** Pieces in the bid that match the filters. */
  matching_pieces: number;
  /** The matching questions, first few. */
  questions: string[];
}

export interface PastBidCount {
  bids: number;
  pieces: number;
  /** Bids per outcome, "unknown" when the bid has no CRM record. */
  by_outcome: Record<string, number>;
  list: PastBid[];
}

interface Row {
  shipped_answer_id: string;
  /** The RFP in the app the bid is matched to, and the library entry the piece is, when either is known. */
  rfp_id: string | null;
  content_item_id: string | null;
  bid_key: string;
  buyer: string;
  entity: string | null;
  line_of_business: string | null;
  shipped_on: string;
  question: string;
  answer_text: string;
  outcome: string | null;
}

const terms = (words?: string) =>
  (words ?? "")
    .toLowerCase()
    .split(/\s+/)
    .map((w) => w.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ""))
    .filter(Boolean);

/** The download's folder often lacks the line of business; a bid matched to its CRM record takes the record's. */
const LOB_OF = `coalesce(s.line_of_business, nullif(r.line_of_business, 'OTHER'))`;
const ENTITY_OF = `coalesce(s.entity, r.entity)`;

function rows(db: Db, f: PastBidFilters): Row[] {
  const where: string[] = [];
  const params: unknown[] = [];
  for (const t of terms(f.words)) {
    where.push(`(instr(lower(s.question), ?) > 0 OR instr(lower(s.answer_text), ?) > 0)`);
    params.push(t, t);
  }
  const add = (clause: string, value: unknown) => {
    where.push(clause);
    params.push(value);
  };
  if (f.entity) add(`${ENTITY_OF} = ?`, f.entity);
  if (f.line_of_business) add(`${LOB_OF} = ?`, f.line_of_business);
  if (f.since) add(`s.shipped_on >= ?`, f.since);
  if (f.until) add(`s.shipped_on <= ?`, f.until);
  if (f.noPractice) where.push(`(s.rfp_id IS NULL OR ${notPracticeRaw("s.rfp_id")})`);
  const all = rawClient(db)
    .prepare(
      `SELECT s.shipped_answer_id, s.rfp_id, s.content_item_id, s.bid_key, s.buyer, ${ENTITY_OF} AS entity, ${LOB_OF} AS line_of_business, s.shipped_on, s.question, s.answer_text,
              (SELECT o.final_outcome FROM outcome_records o WHERE o.rfp_id = s.rfp_id AND o.final_outcome IS NOT NULL ORDER BY o.rowid DESC LIMIT 1) AS outcome
       FROM shipped_answers s LEFT JOIN rfp_opportunities r ON r.rfp_id = s.rfp_id ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
       ORDER BY s.shipped_on DESC, s.bid_key, s.ordinal`,
    )
    .all(...params) as Row[];
  if (!f.buyer) return all;
  const key = clientKey(f.buyer);
  return all.filter((r) => clientKey(r.buyer).includes(key));
}

/** Every past bid matching the filters, counted in full, newest first. */
export function countPastBids(db: Db, f: PastBidFilters, listLimit = 50): PastBidCount {
  const byBid = new Map<string, PastBid>();
  let pieces = 0;
  for (const r of rows(db, f)) {
    pieces++;
    const b = byBid.get(r.bid_key) ?? { bid_key: r.bid_key, buyer: r.buyer, entity: r.entity, line_of_business: r.line_of_business, shipped_on: r.shipped_on, outcome: r.outcome, matching_pieces: 0, questions: [] };
    b.matching_pieces++;
    if (b.questions.length < 3) b.questions.push(r.question);
    if (r.shipped_on > b.shipped_on) b.shipped_on = r.shipped_on;
    byBid.set(r.bid_key, b);
  }
  const list = [...byBid.values()].sort((a, b) => b.shipped_on.localeCompare(a.shipped_on));
  const by_outcome: Record<string, number> = {};
  for (const b of list) by_outcome[b.outcome ?? "unknown"] = (by_outcome[b.outcome ?? "unknown"] ?? 0) + 1;
  return { bids: list.length, pieces, by_outcome, list: list.slice(0, listLimit) };
}

/** Everything TSI sent one buyer, newest first, with the filters' words if given. */
export function toldBuyer(db: Db, buyer: string, words?: string, limit = 100, scope: Pick<PastBidFilters, "noPractice"> = {}) {
  const all = rows(db, { buyer, words, ...scope });
  return { pieces: all.length, bids: new Set(all.map((r) => r.bid_key)).size, list: all.slice(0, limit) };
}
