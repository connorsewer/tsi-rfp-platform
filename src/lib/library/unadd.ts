import { and, desc, eq, gt, ne, sql } from "drizzle-orm";
import { appendEvent } from "@/lib/actions/events";
import type { Reversal, Reversing } from "@/lib/actions/reverse";
import { reverses } from "@/lib/actions/reverse";
import { notSignetsOwn } from "@/lib/domain/actor-kind";
import type { Db } from "@/lib/domain/db";
import type { WorkflowEventRow } from "@/lib/domain/events";
import { content_items, workflow_events } from "@/lib/domain/schema";
import { contentDeletePreview, erase } from "./delete";

const stays = (why: string): Reversal => ({ ok: false, why });

/**
 * Where a bid uses the entry, in words, or null. Every table that names a content_item_id is either here, in
 * contentDeletePreview (citing answers, folded copies, versions, trust decisions), or derived and cleared by erase
 * (embeddings, search, fact links, company reads, open review links, held matches, shipped answers' match).
 */
export function bidUseOf(db: Db, id: string): string | null {
  const first = <T>(q: ReturnType<typeof sql>) => db.all<T>(q)[0];
  const form = first<{ name: string; bid: string }>(
    sql`select a.name, r.rfp_name as bid from required_artifacts a join rfp_opportunities r on r.rfp_id = a.rfp_id where a.content_item_id = ${id} limit 1`,
  );
  if (form) return `it is attached to “${form.name}” on the ${form.bid} bid`;
  const exhibit = first<{ bid: string }>(
    sql`select r.rfp_name as bid from rfp_exhibits x join rfp_opportunities r on r.rfp_id = x.rfp_id where x.from_content_item_id = ${id} limit 1`,
  );
  if (exhibit) return `it is an exhibit on the ${exhibit.bid} bid`;
  const note = first<{ bid: string }>(
    sql`select r.rfp_name as bid from matrix_notes n join rfp_opportunities r on r.rfp_id = n.rfp_id where exists (select 1 from json_each(n.source_content_item_ids) where value = ${id}) limit 1`,
  );
  if (note) return `a matrix note on the ${note.bid} bid uses it`;
  const read = first<{ bid: string | null }>(
    sql`select r.rfp_name as bid from retrieval_snapshots s left join rfp_opportunities r on r.rfp_id = s.rfp_id where exists (select 1 from json_each(s.source_set) where json_extract(value, '$.content_item_id') = ${id}) limit 1`,
  );
  if (read) return read.bid ? `a draft on the ${read.bid} bid read it` : "a draft read it";
  return null;
}

/**
 * An added entry leaves the Library while nothing built on it (no citing answer, bid use, newer version, trust
 * decision, folded entry or later work), by a delete's erase. Its `content.deleted` carries no origin, so no later import is erased by it.
 */
export function takeOutAdded(db: Db, e: WorkflowEventRow, by: Reversing, reason: (title: string) => string, batch = ""): Reversal {
  const item = e.related_object_id ? db.select().from(content_items).where(eq(content_items.content_item_id, e.related_object_id)).get() : undefined;
  const fallback = (e.metadata as { title?: unknown } | null)?.title;
  const title = `“${item?.title ?? (typeof fallback === "string" ? fallback : "That entry")}”`;
  if (!item) return stays(`${title} is no longer in the library, so there is nothing to take out.`);
  const preview = contentDeletePreview(db, item.content_item_id);
  if (preview?.cited_by) return stays(`${title} stays: an answer cited it.`);
  if (preview?.folded.length) return stays(`${title} stays: another entry was folded into it.`);
  const use = bidUseOf(db, item.content_item_id);
  if (use) return stays(`${title} stays: ${use}.`);
  if (item.version !== 1) return stays(`${title} stays: it has a newer version.`);
  // D-643: an approval in the add's own batch is part of the add; one recorded later keeps the entry.
  const lastTrust = db
    .select({ batch: workflow_events.correlation_id })
    .from(workflow_events)
    .where(and(gt(workflow_events.sequence, e.sequence), eq(workflow_events.related_object_id, item.content_item_id), eq(workflow_events.event_type, "content.trust_status_changed")))
    .orderBy(desc(workflow_events.sequence))
    .get();
  if (item.trust_status !== e.new_state && !(batch && lastTrust?.batch === batch)) return stays(`${title} stays: it has had a trust decision.`);
  const since = db
    .select({ id: workflow_events.event_id })
    .from(workflow_events)
    .where(and(gt(workflow_events.sequence, e.sequence), notSignetsOwn(), eq(workflow_events.related_object_id, item.content_item_id), batch ? ne(workflow_events.correlation_id, batch) : undefined))
    .get();
  if (since) return stays(`${title} stays: someone worked on it since.`);
  erase(db, [item.content_item_id]);
  appendEvent(db, by.principal, {
    event_type: "content.deleted",
    previous_state: item.trust_status,
    reason: by.reason ?? reason(item.title),
    related_object_type: "content_item",
    related_object_id: item.content_item_id,
    metadata: { title: item.title, ...reverses(e, by) },
  });
  return { ok: true };
}
