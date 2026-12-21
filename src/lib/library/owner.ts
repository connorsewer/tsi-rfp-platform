import { eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { content_items, people } from "@/lib/domain/schema";
import { isRetired } from "@/lib/domain/trust-sets";
import { recordEvent } from "@/lib/domain/events";

export type AssignOwnerResult = { ok: true; owner_id: string | null } | { ok: false; message: string };

/**
 * The only writer of `content_items.owner_id` after import. A person names the owner (or
 * clears it); the change and the previous owner go on one append-only event. Owners by
 * rule (domain routing) can call this later with a system actor.
 */
export function assignContentOwner(
  db: Db,
  input: { content_item_id: string; owner_id: string | null; actor_id: string; reason?: string; batch_id?: string },
): AssignOwnerResult {
  if (!input.actor_id.trim()) return { ok: false, message: "A person has to make this change." };
  const ownerId = input.owner_id?.trim() || null;
  return db.transaction((tx) => {
    const item = tx.select().from(content_items).where(eq(content_items.content_item_id, input.content_item_id)).get();
    if (!item) return { ok: false, message: "No such library item." } as const;
    if (ownerId && !tx.select({ id: people.person_id }).from(people).where(eq(people.person_id, ownerId)).get()) {
      return { ok: false, message: "That person is not in the roster." } as const;
    }
    if ((item.owner_id ?? null) === ownerId) return { ok: false, message: "That is already the owner." } as const;
    tx.update(content_items).set({ owner_id: ownerId }).where(eq(content_items.content_item_id, item.content_item_id)).run();
    recordEvent(tx, {
      correlation_id: input.batch_id ?? item.content_item_id,
      event_type: "content.owner_assigned",
      previous_state: item.owner_id ?? null,
      new_state: ownerId,
      actor_type: "user",
      actor_id: input.actor_id,
      reason: input.reason?.trim() || null,
      related_object_type: "content_item",
      related_object_id: item.content_item_id,
      metadata: { previous_owner_id: item.owner_id ?? null, owner_id: ownerId, title: item.title, ...(input.batch_id ? { batch_id: input.batch_id } : {}) },
    });
    return { ok: true, owner_id: ownerId } as const;
  });
}

/**
 * D-554. The only writer of `content_items.writer_id`: the person who keeps the entry current. A person
 * names the writer (or clears it); the change and the previous writer go on one append-only event that
 * Undo reverses (`library-undo.ts`). The expert (`owner_id`) is never touched here.
 */
export function assignContentWriter(
  db: Db,
  input: { content_item_id: string; writer_id: string | null; actor_id: string; batch_id?: string },
): { ok: true; writer_id: string | null } | { ok: false; message: string } {
  if (!input.actor_id.trim()) return { ok: false, message: "A person has to make this change." };
  const writerId = input.writer_id?.trim() || null;
  return db.transaction((tx) => {
    const item = tx.select().from(content_items).where(eq(content_items.content_item_id, input.content_item_id)).get();
    if (!item) return { ok: false, message: "No such library item." } as const;
    if (writerId && !tx.select({ id: people.person_id }).from(people).where(eq(people.person_id, writerId)).get()) {
      return { ok: false, message: "That person is not in the roster." } as const;
    }
    if ((item.writer_id ?? null) === writerId) return { ok: false, message: "That is already the writer." } as const;
    tx.update(content_items).set({ writer_id: writerId }).where(eq(content_items.content_item_id, item.content_item_id)).run();
    recordEvent(tx, {
      correlation_id: input.batch_id ?? item.content_item_id,
      event_type: "content.writer_assigned",
      previous_state: item.writer_id ?? null,
      new_state: writerId,
      actor_type: "user",
      actor_id: input.actor_id,
      related_object_type: "content_item",
      related_object_id: item.content_item_id,
      metadata: { previous_writer_id: item.writer_id ?? null, writer_id: writerId, title: item.title, ...(input.batch_id ? { batch_id: input.batch_id } : {}) },
    });
    return { ok: true, writer_id: writerId } as const;
  });
}

/**
 * The entries a subject area's new owner can take over: those in the area's library
 * topic that the old owner holds, or that nobody holds. Retired entries stay where they are.
 * Read once per page; `of(topic, owner)` answers each area from the same rows.
 */
export function areaEntries(db: Db): { of: (domain: string, owner_id: string | null) => string[] } {
  const rows = db
    .select({ id: content_items.content_item_id, owner: content_items.owner_id, trust: content_items.trust_status, topics: content_items.domain_tags })
    .from(content_items)
    .all()
    .filter((r) => !isRetired(r.trust));
  return { of: (domain, owner_id) => rows.filter((r) => (r.topics ?? []).includes(domain) && (r.owner === null || r.owner === owner_id)).map((r) => r.id) };
}
