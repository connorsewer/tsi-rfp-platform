import { and, eq, gt } from "drizzle-orm";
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
 * An added entry leaves the Library while nothing built on it (no citing answer, newer version, trust decision, folded
 * entry or later work), by a delete's erase. Its `content.deleted` carries no origin, so no later import is erased by it.
 */
export function takeOutAdded(db: Db, e: WorkflowEventRow, by: Reversing, reason: (title: string) => string): Reversal {
  const item = e.related_object_id ? db.select().from(content_items).where(eq(content_items.content_item_id, e.related_object_id)).get() : undefined;
  const fallback = (e.metadata as { title?: unknown } | null)?.title;
  const title = `“${item?.title ?? (typeof fallback === "string" ? fallback : "That entry")}”`;
  if (!item) return stays(`${title} is no longer in the library, so there is nothing to take out.`);
  const preview = contentDeletePreview(db, item.content_item_id);
  if (preview?.cited_by) return stays(`${title} stays: an answer cited it.`);
  if (preview?.folded.length) return stays(`${title} stays: another entry was folded into it.`);
  if (item.version !== 1) return stays(`${title} stays: it has a newer version.`);
  if (item.trust_status !== e.new_state) return stays(`${title} stays: it has had a trust decision.`);
  const since = db
    .select({ id: workflow_events.event_id })
    .from(workflow_events)
    .where(and(gt(workflow_events.sequence, e.sequence), notSignetsOwn(), eq(workflow_events.related_object_id, item.content_item_id)))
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
