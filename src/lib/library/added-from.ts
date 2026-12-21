import { and, desc, eq, inArray, isNotNull, sql } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { response_items, shipped_answers, sme_questions, workflow_events } from "@/lib/domain/schema";

/**
 * D-643. The bid an entry came in from: its newest `content.created` event's From RFPs candidate, named as the Bid
 * filter names a bid (RFP id, else `download:<bid_key>`), so one bid is one value. Hand-written entries and new
 * versions have none. Every reader calls this one function, so a stored column later changes only this place.
 */
export function addedFromOf(db: Db, ids?: readonly string[]): Map<string, string> {
  if (ids && !ids.length) return new Map();
  const candidate = sql<string | null>`json_extract(${workflow_events.metadata}, '$.candidate')`;
  const created = db
    .select({ item: workflow_events.related_object_id, candidate })
    .from(workflow_events)
    .where(and(eq(workflow_events.event_type, "content.created"), isNotNull(candidate), ids ? inArray(workflow_events.related_object_id, [...ids]) : undefined))
    .orderBy(desc(workflow_events.sequence))
    .all();
  const firstFor = new Map<string, string>();
  for (const r of created) if (r.item && r.candidate && !firstFor.has(r.item)) firstFor.set(r.item, r.candidate);

  const byKind = (kind: string) => [...new Set([...firstFor.values()].filter((c) => c.startsWith(`${kind}:`)).map((c) => c.slice(kind.length + 1)))];
  const bid = new Map<string, string>();
  const shipped = byKind("shipped_answer");
  if (shipped.length)
    for (const r of db.select({ id: shipped_answers.shipped_answer_id, rfp: shipped_answers.rfp_id, key: shipped_answers.bid_key }).from(shipped_answers).where(inArray(shipped_answers.shipped_answer_id, shipped)).all())
      bid.set(`shipped_answer:${r.id}`, r.rfp ?? `download:${r.key}`);
  const answers = byKind("response_item");
  if (answers.length)
    for (const r of db.select({ id: response_items.response_item_id, rfp: response_items.rfp_id }).from(response_items).where(inArray(response_items.response_item_id, answers)).all())
      bid.set(`response_item:${r.id}`, r.rfp);
  const questions = byKind("sme_question");
  if (questions.length)
    for (const r of db.select({ id: sme_questions.sme_question_id, rfp: sme_questions.rfp_id }).from(sme_questions).where(inArray(sme_questions.sme_question_id, questions)).all())
      bid.set(`sme_question:${r.id}`, r.rfp);

  const out = new Map<string, string>();
  for (const [item, c] of firstFor) {
    const b = bid.get(c);
    if (b) out.set(item, b);
  }
  return out;
}
