import { eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { content_items } from "@/lib/domain/schema";
import { recordEvent } from "@/lib/domain/events";
import { isOneClient, oneClientMark, type OneClientMark } from "./one-client-read";

export { isOneClient, oneClientMark, oneClientRead, oneClientSql, type OneClientMark } from "./one-client-read";

/**
 * D-213. Whether a library answer was written for one client. The tagging pass reads it from the
 * text (`metadata.enrichment.client_specific`, on the text it read), and drafting ranks such an
 * answer lower and tells the drafter to take only what holds for TSI in general. A person's word
 * (`metadata.one_client`) outranks the read either way: "it's general" lifts the lower rank, "it's
 * for one client" adds it. Clearing the word goes back to the read. A re-import keeps the word.
 */

export type OneClientResult = { ok: true; message: string } | { ok: false; message: string };

/**
 * A person's word on whether the entry was written for one client, or null to go back to the
 * tagging pass's read. One `content.one_client_set` event, with the marks before and after so
 * Undo this turn puts back exactly what was there.
 */
export function setOneClient(db: Db, input: { content_item_id: string; one_client: boolean | null; actor_id: string; at?: string }): OneClientResult {
  if (!input.actor_id.trim()) return { ok: false, message: "A person has to make this change." };
  const item = db.select().from(content_items).where(eq(content_items.content_item_id, input.content_item_id)).get();
  if (!item) return { ok: false, message: "No such library item." };
  const before = oneClientMark(item.metadata);
  if (input.one_client === null && !before) return { ok: false, message: "It already follows the tagging pass's read." };
  if (input.one_client !== null && before?.value === input.one_client) return { ok: false, message: input.one_client ? "It is already marked as written for one client." : "It is already marked as general." };
  const at = input.at ?? new Date().toISOString();
  const { one_client: _old, ...rest } = item.metadata as Record<string, unknown>;
  const after: OneClientMark | null = input.one_client === null ? null : { value: input.one_client, by: input.actor_id, at };
  const metadata = after ? { ...rest, one_client: after } : rest;
  const wasOne = isOneClient(item.metadata, item.content_hash);
  const nowOne = isOneClient(metadata, item.content_hash);
  db.transaction((tx) => {
    tx.update(content_items).set({ metadata }).where(eq(content_items.content_item_id, item.content_item_id)).run();
    recordEvent(tx, {
      correlation_id: `content-one-client-${item.content_item_id}`,
      event_type: "content.one_client_set",
      previous_state: wasOne ? "one_client" : "general",
      new_state: nowOne ? "one_client" : "general",
      actor_type: "user",
      actor_id: input.actor_id,
      related_object_type: "content_item",
      related_object_id: item.content_item_id,
      metadata: { title: item.title, mark_before: (item.metadata as Record<string, unknown>).one_client ?? null, mark_after: after },
    });
  });
  if (input.one_client === null) return { ok: true, message: nowOne ? "Back to the tagging pass's read: written for one client, so drafting ranks it lower." : "Back to the tagging pass's read: general." };
  return { ok: true, message: input.one_client ? "Marked as written for one client. Drafting ranks it lower." : "Marked as general. Drafting ranks it as usual." };
}
