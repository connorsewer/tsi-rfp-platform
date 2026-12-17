import { contentHash } from "@/lib/text/hash";
import { asc, eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import type { CONTENT_TYPE, CONTENT_VERSION_VIA } from "@/lib/domain/enums";
import { content_item_versions, content_items, verification_ledger } from "@/lib/domain/schema";
import { ensureFts, indexContentItem, metadataTagText, tagText } from "@/lib/retrieve/fts";
import { APPROVED_TRUST } from "@/lib/retrieve/trust";
import { recordEvent } from "@/lib/domain/events";
import { refreshAnswerLinks } from "@/lib/library/fact-links";
import { txDb } from "@/lib/domain/tx";

/**
 * Hand-written library text. The only writers of a library item's words after import: an
 * edit never overwrites without a trace, it writes the next row in `content_item_versions`
 * and moves the item's version on. New words on an approved item go back to review, the
 * same rule an approved answer follows, because nobody has approved them yet. Promotion
 * stays `promoteContentItem`'s (always-human list); nothing here can raise trust.
 */

export type ContentItemRow = typeof content_items.$inferSelect;
export type ContentVersionRow = typeof content_item_versions.$inferSelect;
type Via = (typeof CONTENT_VERSION_VIA)[number];

export type EditContentResult =
  | { ok: true; item: ContentItemRow; version: number; demoted: boolean }
  | { ok: false; message: string };

/** Every version of an item's words, oldest first. Items never edited have none. */
export function contentVersions(db: Db, content_item_id: string): ContentVersionRow[] {
  return db.select().from(content_item_versions).where(eq(content_item_versions.content_item_id, content_item_id)).orderBy(asc(content_item_versions.version)).all();
}

/** The importer's formula (lib/text/hash.ts), so snapshots and dedup read edits the same way. */
export { contentHash };

const reindex = (db: Db, item: ContentItemRow) => {
  ensureFts(db);
  indexContentItem(db, { content_item_id: item.content_item_id, title: item.title, body: item.content_text_or_reference, tags: tagText(metadataTagText(item.metadata), item.line_of_business_tags, item.domain_tags) });
};

/**
 * D-566. A From RFPs decision on an entry: the batch the decision was made in, which its Undo reads, what a sent
 * proposal's piece pointed at before it became this entry's words, and the flags a person added the words over.
 */
export interface FromRfps {
  batch_id: string;
  shipped_before?: { content_item_id: string | null; match: string | null; match_score: number | null };
  vouched?: string[];
}

/**
 * Writes version n+1 of a library item. `via` says how the words arrived: typed in the app,
 * through a review link, or accepted from an uploaded document.
 */
export function editContentItem(
  db: Db,
  input: {
    content_item_id: string;
    title?: string;
    body: string;
    actor_id: string;
    via?: Exclude<Via, "import">;
    note?: string;
    related_object_id?: string;
    base_version?: number;
    candidate?: string;
    batch_id?: string;
    /** A person's own Save on the entry's page (WO-ask slice B): the one edit Undo this turn takes back, so its event keeps what to put back. */
    entry_save?: true;
    from_rfps?: FromRfps;
    /** D-226: the new words come with their approval (an owner's on an RFP), which the caller records, so the entry keeps its trust. */
    keep_trust?: true;
  },
): EditContentResult {
  const actor = input.actor_id.trim();
  if (!actor) return { ok: false, message: "A person has to make this change." };
  const body = input.body.replace(/\r\n/g, "\n").trim();
  if (!body) return { ok: false, message: "An entry needs text." };

  const result = db.transaction((tx) => {
    const item = tx.select().from(content_items).where(eq(content_items.content_item_id, input.content_item_id)).get();
    if (!item) return { ok: false, message: "No such library item." } as const;
    if (input.base_version !== undefined && input.base_version !== item.version) {
      return { ok: false, message: `Someone saved version ${item.version} while you were editing. Reload to see it, then edit again.` } as const;
    }
    const title = input.title?.trim() || item.title;
    if (title === item.title && body === item.content_text_or_reference) return { ok: false, message: "Nothing changed, so no version was written." } as const;

    // The words it started with become a version the first time anyone edits it.
    const hasHistory = tx.select({ v: content_item_versions.version }).from(content_item_versions).where(eq(content_item_versions.content_item_id, item.content_item_id)).get();
    if (!hasHistory) {
      tx.insert(content_item_versions)
        .values({
          content_item_id: item.content_item_id,
          version: item.version,
          title: item.title,
          body: item.content_text_or_reference,
          content_hash: item.content_hash,
          actor_id: "retrieve.import",
          via: "import",
          created_at: item.created_at,
        })
        .run();
    }

    const at = new Date().toISOString();
    const version = item.version + 1;
    const hash = contentHash(title, body);
    tx.insert(content_item_versions)
      .values({
        content_item_id: item.content_item_id,
        version,
        title,
        body,
        content_hash: hash,
        actor_id: actor,
        via: input.via ?? "app",
        note: input.note?.trim() || null,
        related_object_id: input.related_object_id ?? null,
        created_at: at,
      })
      .run();

    const demoted = !input.keep_trust && (APPROVED_TRUST as readonly string[]).includes(item.trust_status);
    // The refine pass's marks (folded as a duplicate, conflicts, no real answer) were
    // read from the old words. They're kept for the record but no longer apply, so drafting can
    // use the new words, and the next refine run reads the entry again.
    // Answers folded into this one (`variants`) stay folded into it.
    const { refine, ...kept } = item.metadata as Record<string, unknown> & { refine?: { variants?: string[] } };
    const updated = tx
      .update(content_items)
      .set({
        title,
        content_text_or_reference: body,
        content_hash: hash,
        version,
        ...(demoted ? { trust_status: "review_needed" as const } : {}),
        // A re-import must not put the old words back over a person's edit (see writeRow).
        metadata: {
          ...kept,
          ...(refine ? { refine_before_edit: { ...refine, version: item.version }, ...(refine.variants?.length ? { refine: { variants: refine.variants } } : {}) } : {}),
          edited_in_app: { version, at, by: actor },
        },
      })
      .where(eq(content_items.content_item_id, item.content_item_id))
      .returning()
      .get();
    refreshAnswerLinks(txDb(tx), [item.content_item_id]);

    const correlation_id = `content-edit-${item.content_item_id}`;
    recordEvent(tx, {
      correlation_id,
      event_type: "content.edited",
      previous_state: String(item.version),
      new_state: String(version),
      actor_type: "user",
      actor_id: actor,
      reason: input.note?.trim() || null,
      related_object_type: "content_item",
      related_object_id: item.content_item_id,
      metadata: {
        from_version: item.version,
        version,
        via: input.via ?? "app",
        title_changed: title !== item.title,
        characters: body.length,
        related_object_id: input.related_object_id ?? null,
        ...(input.candidate ? { candidate: input.candidate } : {}),
        ...(input.batch_id ? { batch_id: input.batch_id } : {}),
        ...(input.from_rfps ? { from_rfps: input.from_rfps.batch_id, shipped_before: input.from_rfps.shipped_before ?? null, vouched: input.from_rfps.vouched ?? [] } : {}),
        ...(input.entry_save ? { entry_save: { title: item.title, trust_before: item.trust_status, metadata_before: { refine: refine ?? null, refine_before_edit: kept.refine_before_edit ?? null, edited_in_app: kept.edited_in_app ?? null } } } : {}),
      },
    });

    if (demoted) {
      const note = `Version ${version} changed the words, so the approval of version ${item.version} no longer covers them.`;
      const ledger = tx
        .insert(verification_ledger)
        .values({ content_item_id: item.content_item_id, from_trust_status: item.trust_status, to_trust_status: "review_needed", actor_id: actor, note })
        .returning()
        .get();
      recordEvent(tx, {
        correlation_id,
        event_type: "content.trust_status_changed",
        previous_state: item.trust_status,
        new_state: "review_needed",
        actor_type: "user",
        actor_id: actor,
        reason: note,
        related_object_type: "content_item",
        related_object_id: item.content_item_id,
        metadata: { ledger_id: ledger.ledger_id, cause: "edited" },
      });
    }

    return { ok: true, item: updated, version, demoted } as const;
  });
  if (result.ok) reindex(db, result.item);
  return result;
}

type ContentType = (typeof CONTENT_TYPE)[number];

export type CreateContentResult = { ok: true; item: ContentItemRow } | { ok: false; message: string };

/**
 * A library entry written by hand. It starts unreviewed like anything imported (BR-012):
 * the writer can send it for review or record a trust decision next.
 */
export function createContentItem(
  db: Db,
  input: {
    title: string;
    body: string;
    content_type?: ContentType;
    domain_tags?: string[];
    line_of_business_tags?: string[];
    actor_id: string;
    note?: string;
    /** Where the words came from when not typed here, e.g. an approved RFP answer (the inbox). */
    origin?: string;
    origin_ref?: string;
    /** The inbox candidate this entry accepts, so the inbox knows it was decided. */
    candidate?: string;
    from_rfps?: FromRfps;
    writer_id?: string | null;
  },
): CreateContentResult {
  const actor = input.actor_id.trim();
  if (!actor) return { ok: false, message: "A person has to write the entry." };
  const title = input.title.trim();
  const body = input.body.replace(/\r\n/g, "\n").trim();
  if (!title) return { ok: false, message: "Give the entry a question or heading." };
  if (!body) return { ok: false, message: "An entry needs text." };

  const result = db.transaction((tx) => {
    const at = new Date().toISOString();
    const hash = contentHash(title, body);
    const item = tx
      .insert(content_items)
      .values({
        title,
        content_type: input.content_type ?? "atomic_answer",
        content_text_or_reference: body,
        content_hash: hash,
        domain_tags: input.domain_tags ?? [],
        line_of_business_tags: input.line_of_business_tags ?? [],
        origin: input.origin ?? "manual",
        origin_ref: input.origin_ref ?? null,
        owner_id: null,
        writer_id: input.writer_id ?? null,
        metadata: { edited_in_app: { version: 1, at, by: actor } },
        created_at: at,
      })
      .returning()
      .get();
    refreshAnswerLinks(txDb(tx), [item.content_item_id]);
    tx.insert(content_item_versions)
      .values({ content_item_id: item.content_item_id, version: 1, title, body, content_hash: hash, actor_id: actor, via: "app", note: input.note?.trim() || null, created_at: at })
      .run();
    recordEvent(tx, {
      correlation_id: `content-edit-${item.content_item_id}`,
      event_type: "content.created",
      new_state: item.trust_status,
      actor_type: "user",
      actor_id: actor,
      related_object_type: "content_item",
      related_object_id: item.content_item_id,
      metadata: {
        version: 1,
        content_type: item.content_type,
        characters: body.length,
        ...(input.candidate ? { candidate: input.candidate } : {}),
        ...(input.from_rfps ? { from_rfps: input.from_rfps.batch_id, shipped_before: input.from_rfps.shipped_before ?? null, vouched: input.from_rfps.vouched ?? [] } : {}),
      },
    });
    return { ok: true, item } as const;
  });
  reindex(db, result.item);
  return result;
}
