import { and, eq, gt, gte, ne, sql } from "drizzle-orm";
import { notSignetsOwn } from "@/lib/domain/actor-kind";
import { appendEvent } from "@/lib/actions/events";
import { canonical } from "@/lib/actions/preview";
import { reverses, UNDID, type Reversal, type Reverser } from "@/lib/actions/reverse";
import type { Db } from "@/lib/domain/db";
import type { WorkflowEventRow } from "@/lib/domain/events";
import { content_item_versions, content_items, proposed_changes, retrieval_snapshots, review_requests, verification_ledger, workflow_events } from "@/lib/domain/schema";
import { ensureFts, indexContentItem, metadataTagText, tagText } from "@/lib/retrieve/fts";
import type { SetInApp } from "./bulk";
import type { EntryCadence } from "./review-cadence";
import { documentRowFor, sideNow, type DocumentSide } from "./document-details";
import { refreshAnswerLinks } from "@/lib/library/fact-links";
import { restoreShipped } from "./inbox-undo";

/**
 * The reverses of a library entry's field changes, for Undo this turn
 * (`@/lib/actions/reverse`): its owner, topics, line of business, type, next recheck date, cadence,
 * restricted mark, one-client mark, a document's details, and the words a person saved on its page. Each puts back exactly what the event
 * says was there, the mark a person's change leaves on a field an import also writes included, and
 * appends the same kind of event with before and after swapped; a Save's words come back as a new version. Each runs only while the entry still
 * holds what the act left; otherwise the change stays, and says so.
 *
 * Every writer of these events but the Save is a run Undo may reverse, so those reversers take every
 * event of their type. Of the edits, only a Save on the entry's own page and an update from From RFPs (D-566) are
 * (`entry_save`): a merge, a find and replace or a fact edit is a card Ask never runs, and stays.
 */

type Meta = Record<string, unknown>;
const meta = (e: WorkflowEventRow) => (e.metadata ?? {}) as Meta;
const named = (e: WorkflowEventRow, title?: string) => `“${title ?? (typeof meta(e).title === "string" ? (meta(e).title as string) : "That entry")}”`;
const stays = (why: string): Reversal => ({ ok: false, why });
const gone = (e: WorkflowEventRow) => stays(`${named(e)} is no longer in the library, so there is nothing to put back.`);
const changed = (e: WorkflowEventRow, what: string) => stays(`${what} ${named(e)} has changed since, so it stays as it is now.`);

type Item = typeof content_items.$inferSelect;
const entryOf = (db: Db, e: WorkflowEventRow): Item | undefined =>
  e.related_object_id ? db.select().from(content_items).where(eq(content_items.content_item_id, e.related_object_id)).get() : undefined;

/** The entry's metadata with one field's in-app mark put back as it was: set, or gone when there was none. */
function inAppBack(metadata: Meta, field: string, was: unknown): Meta {
  const marks = { ...((metadata.set_in_app as Record<string, SetInApp> | undefined) ?? {}) };
  if (was) marks[field] = was as SetInApp;
  else delete marks[field];
  const { set_in_app: _old, ...rest } = metadata;
  return Object.keys(marks).length ? { ...rest, set_in_app: marks } : rest;
}

/** Tags and words are what search matches, so an entry they come back to is indexed again. */
function reindex(db: Db, content_item_id: string) {
  const r = db.select().from(content_items).where(eq(content_items.content_item_id, content_item_id)).get();
  if (!r) return;
  ensureFts(db);
  indexContentItem(db, { content_item_id: r.content_item_id, title: r.title, body: r.content_text_or_reference, tags: tagText(metadataTagText(r.metadata), r.line_of_business_tags, r.domain_tags) });
}

const reverseOwner: Reverser = (db, e, by) => {
  const item = entryOf(db, e);
  if (!item) return gone(e);
  if ((item.owner_id ?? null) !== (e.new_state ?? null)) return changed(e, "Who owns");
  const back = e.previous_state ?? null;
  db.update(content_items).set({ owner_id: back }).where(eq(content_items.content_item_id, item.content_item_id)).run();
  appendEvent(db, by.principal, {
    event_type: "content.owner_assigned",
    previous_state: item.owner_id ?? null,
    new_state: back,
    reason: UNDID,
    related_object_type: "content_item",
    related_object_id: item.content_item_id,
    metadata: { previous_owner_id: item.owner_id ?? null, owner_id: back, title: item.title, ...reverses(e, by) },
  });
  return { ok: true };
};

/** D-554. The writer back as the event says it was, while the entry still has the writer the act left. */
const reverseWriter: Reverser = (db, e, by) => {
  const item = entryOf(db, e);
  if (!item) return gone(e);
  if ((item.writer_id ?? null) !== (e.new_state ?? null)) return changed(e, "Who writes");
  const back = e.previous_state ?? null;
  db.update(content_items).set({ writer_id: back }).where(eq(content_items.content_item_id, item.content_item_id)).run();
  appendEvent(db, by.principal, {
    event_type: "content.writer_assigned",
    previous_state: item.writer_id ?? null,
    new_state: back,
    reason: by.reason ?? UNDID,
    related_object_type: "content_item",
    related_object_id: item.content_item_id,
    metadata: { previous_writer_id: item.writer_id ?? null, writer_id: back, title: item.title, ...reverses(e, by) },
  });
  return { ok: true };
};

type TagColumn = "domain_tags" | "line_of_business_tags";
const TAG_WORDS: Record<string, string> = { domain_tags: "The topics of", line_of_business_tags: "The line of business of", content_type: "The type of" };

const reverseRetag: Reverser = (db, e, by) => {
  const item = entryOf(db, e);
  if (!item) return gone(e);
  const m = meta(e) as { field?: string; before?: string[]; after?: string[]; set_in_app_before?: unknown };
  const field = m.field;
  if (!field || !Array.isArray(m.before) || !Array.isArray(m.after)) return stays(`${named(e)} cannot be checked against what was changed, so it stays.`);
  const now = field === "content_type" ? [item.content_type] : (item[field as TagColumn] ?? []);
  if (canonical(now) !== canonical(m.after)) return changed(e, TAG_WORDS[field] ?? "The tags of");
  const value = field === "content_type" ? m.before[0] : m.before;
  db.update(content_items)
    .set({ [field]: value, metadata: inAppBack(item.metadata as Meta, field, m.set_in_app_before) })
    .where(eq(content_items.content_item_id, item.content_item_id))
    .run();
  // The type decides whether the entry is an answer the Facts registry counts.
  if (field === "content_type") refreshAnswerLinks(db, [item.content_item_id]);
  appendEvent(db, by.principal, {
    event_type: "content.retagged",
    previous_state: now.join(",") || null,
    new_state: m.before.join(",") || null,
    reason: UNDID,
    related_object_type: "content_item",
    related_object_id: item.content_item_id,
    metadata: { field, before: now, after: m.before, title: item.title, ...reverses(e, by) },
  });
  if (field !== "content_type") reindex(db, item.content_item_id);
  return { ok: true };
};

const reverseReviewDate: Reverser = (db, e, by) => {
  const item = entryOf(db, e);
  if (!item) return gone(e);
  if ((item.next_review_due_at ?? null) !== (e.new_state ?? null)) return changed(e, "The next recheck date of");
  const back = e.previous_state ?? null;
  db.update(content_items)
    .set({ next_review_due_at: back, metadata: inAppBack(item.metadata as Meta, "next_review_due_at", meta(e).set_in_app_before) })
    .where(eq(content_items.content_item_id, item.content_item_id))
    .run();
  appendEvent(db, by.principal, {
    event_type: "content.review_date_set",
    previous_state: item.next_review_due_at ?? null,
    new_state: back,
    reason: UNDID,
    related_object_type: "content_item",
    related_object_id: item.content_item_id,
    metadata: { title: item.title, ...reverses(e, by) },
  });
  return { ok: true };
};

const reverseCadence: Reverser = (db, e, by) => {
  const item = entryOf(db, e);
  if (!item) return gone(e);
  if ((item.review_cadence ?? null) !== (e.new_state ?? null)) return changed(e, "How often it rechecks");
  const back = (e.previous_state ?? null) as EntryCadence | null;
  db.update(content_items)
    .set({ review_cadence: back, metadata: inAppBack(item.metadata as Meta, "review_cadence", meta(e).set_in_app_before) })
    .where(eq(content_items.content_item_id, item.content_item_id))
    .run();
  appendEvent(db, by.principal, {
    event_type: "content.review_cadence_set",
    previous_state: item.review_cadence ?? null,
    new_state: back,
    reason: UNDID,
    related_object_type: "content_item",
    related_object_id: item.content_item_id,
    metadata: { before: item.review_cadence ?? null, after: back, title: item.title, ...reverses(e, by) },
  });
  return { ok: true };
};

type Marks = { restricted: unknown; restricted_lifted: unknown };

const reverseRestricted: Reverser = (db, e, by) => {
  const item = entryOf(db, e);
  if (!item) return gone(e);
  const m = meta(e) as { before?: unknown; after?: unknown; marks_before?: Marks; marks_after?: Marks };
  if (!m.marks_before || !m.marks_after) return stays(`${named(e)} cannot be checked against what was changed, so it stays.`);
  const current = item.metadata as Meta;
  if (canonical({ restricted: current.restricted ?? null, restricted_lifted: current.restricted_lifted ?? null }) !== canonical(m.marks_after)) return changed(e, "Whether it is restricted,");
  const { restricted: _r, restricted_lifted: _l, ...rest } = current;
  const metadata: Meta = {
    ...rest,
    ...(m.marks_before.restricted ? { restricted: m.marks_before.restricted } : {}),
    ...(m.marks_before.restricted_lifted ? { restricted_lifted: m.marks_before.restricted_lifted } : {}),
  };
  db.update(content_items).set({ metadata }).where(eq(content_items.content_item_id, item.content_item_id)).run();
  appendEvent(db, by.principal, {
    event_type: "content.restricted_set",
    previous_state: e.new_state,
    new_state: e.previous_state,
    reason: UNDID,
    related_object_type: "content_item",
    related_object_id: item.content_item_id,
    metadata: { before: m.after ?? [], after: m.before ?? [], title: item.title, marks_before: m.marks_after, marks_after: m.marks_before, ...reverses(e, by) },
  });
  return { ok: true };
};

const reverseOneClient: Reverser = (db, e, by) => {
  const item = entryOf(db, e);
  if (!item) return gone(e);
  const m = meta(e) as { mark_before?: unknown; mark_after?: unknown };
  if (!("mark_before" in m) || !("mark_after" in m)) return stays(`${named(e)} cannot be checked against what was changed, so it stays.`);
  const current = item.metadata as Meta;
  if (canonical(current.one_client ?? null) !== canonical(m.mark_after ?? null)) return changed(e, "Whether it reads as written for one client,");
  const { one_client: _o, ...rest } = current;
  const metadata: Meta = m.mark_before ? { ...rest, one_client: m.mark_before } : rest;
  db.update(content_items).set({ metadata }).where(eq(content_items.content_item_id, item.content_item_id)).run();
  appendEvent(db, by.principal, {
    event_type: "content.one_client_set",
    previous_state: e.new_state,
    new_state: e.previous_state,
    reason: UNDID,
    related_object_type: "content_item",
    related_object_id: item.content_item_id,
    metadata: { title: item.title, mark_before: m.mark_after ?? null, mark_after: m.mark_before ?? null, ...reverses(e, by) },
  });
  return { ok: true };
};

const reverseDocumentDetails: Reverser = (db, e, by) => {
  const item = entryOf(db, e);
  if (!item) return gone(e);
  const m = meta(e) as { before?: DocumentSide; after?: DocumentSide; changed?: string[] };
  if (!m.before || !m.after) return stays(`${named(e)} cannot be checked against what was changed, so it stays.`);
  // Everything the save set, marks included, must still read as it left it.
  if (canonical(sideNow(item)) !== canonical(m.after)) return changed(e, "The details of");
  db.update(content_items).set(documentRowFor(item, m.before)).where(eq(content_items.content_item_id, item.content_item_id)).run();
  appendEvent(db, by.principal, {
    event_type: "content.document_details_set",
    previous_state: e.new_state,
    new_state: e.previous_state,
    reason: UNDID,
    related_object_type: "content_item",
    related_object_id: item.content_item_id,
    metadata: { title: item.title, changed: m.changed ?? [], before: m.after, after: m.before, ...reverses(e, by) },
  });
  return { ok: true };
};

type Saved = {
  version?: unknown;
  entry_save?: { title?: unknown; trust_before?: unknown; metadata_before?: Record<string, unknown> };
};

/** Why a Save's words stay, or null when the entry is exactly as the Save left it and nothing has happened to it since. */
function touched(db: Db, e: WorkflowEventRow, item: Item, m: Saved, demotion: WorkflowEventRow | undefined): string | null {
  const t = named(e, item.title);
  if (item.version !== m.version) return `${t} has a newer version since, so it stays as it is now.`;
  const row = db.select().from(content_item_versions).where(and(eq(content_item_versions.content_item_id, item.content_item_id), eq(content_item_versions.version, item.version))).get();
  if (!row || row.content_hash !== item.content_hash) return `The words of ${t} have changed since, so they stay as they are now.`;
  // The trust the Save left: back in review when it sent an approved entry there, else what it was. An approval given since stops it.
  if (item.trust_status !== (demotion ? demotion.new_state : m.entry_save?.trust_before)) return `${t} has had a trust decision since, so it stays as it is now.`;
  // Anything a person or an agent did on the entry after the Save, its own demotion aside.
  const since = db
    .select({ id: workflow_events.event_id })
    .from(workflow_events)
    .where(and(gt(workflow_events.sequence, e.sequence), notSignetsOwn(), eq(workflow_events.related_object_id, item.content_item_id), ...(demotion ? [ne(workflow_events.event_id, demotion.event_id)] : [])))
    .get();
  if (since) return `Someone worked on ${t} since, so it stays as it is now.`;
  if (db.select({ id: proposed_changes.proposed_change_id }).from(proposed_changes).where(and(eq(proposed_changes.target_type, "content_item"), eq(proposed_changes.target_id, item.content_item_id), gte(proposed_changes.current_version, item.version))).get())
    return `New words were proposed for ${t} since, so it stays as it is now.`;
  if (db.select({ id: review_requests.review_id }).from(review_requests).where(and(eq(review_requests.target_type, "content_item"), eq(review_requests.target_id, item.content_item_id), gt(review_requests.created_at, e.event_at))).get())
    return `${t} was sent for review since, so it stays as it is now.`;
  // A draft read these words since: they are what its answer cites.
  const read = sql`exists (select 1 from json_each(${retrieval_snapshots.source_set}) where json_extract(value, '$.content_item_id') = ${item.content_item_id} and json_extract(value, '$.content_hash') = ${item.content_hash})`;
  if (db.select({ id: retrieval_snapshots.retrieval_snapshot_id }).from(retrieval_snapshots).where(and(gt(retrieval_snapshots.created_at, e.event_at), read)).get())
    return `A draft read the new words of ${t} since, so they stay.`;
  return null;
}

/**
 * The words a person saved on the entry's page come off. Version history is append-only, so the
 * words before the Save come back as the next version, byte for byte, and both versions stay on
 * the record. When the Save sent an approved entry back to review, the approval comes back with
 * those words, as the person's own reversing ledger row (D-049, as a decision undone straight after
 * is): the approval covered exactly these words. Nothing here approves anything else.
 */
const reverseSave: Reverser = (db, e, by) => {
  const item = entryOf(db, e);
  if (!item) return gone(e);
  const m = meta(e) as Saved;
  const saved = m.entry_save;
  if (!saved || typeof m.version !== "number") return stays(`${named(e)} cannot be checked against what was saved, so it stays.`);
  const demotion = db
    .select()
    .from(workflow_events)
    .where(and(eq(workflow_events.correlation_id, e.correlation_id), eq(workflow_events.event_type, "content.trust_status_changed"), eq(workflow_events.related_object_id, item.content_item_id), gt(workflow_events.sequence, e.sequence)))
    .all()
    .find((d) => (d.metadata as Meta | null)?.cause === "edited" && d.previous_state === saved.trust_before);
  const why = touched(db, e, item, m, demotion);
  if (why) return stays(why);

  const before = db.select().from(content_item_versions).where(and(eq(content_item_versions.content_item_id, item.content_item_id), eq(content_item_versions.version, m.version - 1))).get();
  if (!before) return stays(`${named(e, item.title)} has no earlier words to put back, so it stays.`);
  const version = item.version + 1;
  db.insert(content_item_versions)
    .values({ content_item_id: item.content_item_id, version, title: before.title, body: before.body, content_hash: before.content_hash, actor_id: by.principal.actor_id, via: "app", note: `Undo this turn put back the words of version ${before.version}.` })
    .run();

  const { refine: _r, refine_before_edit: _b, edited_in_app: _e, ...rest } = item.metadata as Meta;
  const was = saved.metadata_before ?? {};
  const metadata: Meta = { ...rest, ...Object.fromEntries(Object.entries(was).filter(([, v]) => v !== null && v !== undefined)) };
  const back = demotion?.previous_state ?? null;
  db.update(content_items)
    .set({ title: before.title, content_text_or_reference: before.body, content_hash: before.content_hash, version, metadata, ...(back ? { trust_status: back as Item["trust_status"] } : {}) })
    .where(eq(content_items.content_item_id, item.content_item_id))
    .run();
  refreshAnswerLinks(db, [item.content_item_id]);
  // D-566: a sent proposal's piece the update made these words points back where it did.
  restoreShipped(db, e);
  appendEvent(db, by.principal, {
    event_type: "content.edited",
    previous_state: String(item.version),
    new_state: String(version),
    reason: UNDID,
    related_object_type: "content_item",
    related_object_id: item.content_item_id,
    metadata: { from_version: item.version, version, restored_from: before.version, title: before.title, title_changed: before.title !== item.title, characters: before.body.length, ...reverses(e, by) },
  });
  if (demotion && back) {
    const note = `Undo this turn put back the words of version ${before.version} as version ${version}, so the approval that covered them covers them again.`;
    const ledger = db
      .insert(verification_ledger)
      .values({ content_item_id: item.content_item_id, from_trust_status: item.trust_status, to_trust_status: back as Item["trust_status"], actor_id: by.principal.actor_id, note })
      .returning()
      .get();
    appendEvent(db, by.principal, {
      event_type: "content.trust_status_changed",
      previous_state: item.trust_status,
      new_state: back,
      reason: "Undo this turn put the approval back: the words it covered are back.",
      related_object_type: "content_item",
      related_object_id: item.content_item_id,
      metadata: { ledger_id: ledger.ledger_id, cause: "undid_edit", title: before.title, ...reverses(demotion, by) },
    });
  }
  reindex(db, item.content_item_id);
  return { ok: true };
};
reverseSave.takes = (e) => !!(e.metadata as Saved | null)?.entry_save;

export const LIBRARY_REVERSERS = {
  "content.owner_assigned": reverseOwner,
  "content.writer_assigned": reverseWriter,
  "content.retagged": reverseRetag,
  "content.review_date_set": reverseReviewDate,
  "content.review_cadence_set": reverseCadence,
  "content.restricted_set": reverseRestricted,
  "content.one_client_set": reverseOneClient,
  "content.document_details_set": reverseDocumentDetails,
  "content.edited": reverseSave,
} satisfies Record<string, Reverser>;
