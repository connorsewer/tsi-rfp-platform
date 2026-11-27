import { and, desc, eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { CONTENT_TYPE } from "@/lib/domain/enums";
import { content_items, verification_ledger } from "@/lib/domain/schema";
import { promoteContentItem } from "@/lib/domain/trust";
import { bulkRetag, bulkSetReviewDate, inAppOf, reviewDateIso, type SetInApp } from "./bulk";
import { isEntryCycleChoice, nextRecheckAfter, type EntryCycleChoice } from "./review-cadence";
import { NEVER } from "./keeping-terms";
import { TAG_VALUES, type TagField } from "./bulk-choices";
import { beforeApprove } from "./before-approve";
import { editContentItem } from "./edit";
import { conditionsFromNote } from "./trust-decision";
import { recordTrustDecisionCore } from "./trust-decision-record";
import { isRetired } from "@/lib/domain/trust-sets";
import { recordEvent } from "@/lib/domain/events";
import { refreshAnswerLinks } from "@/lib/library/fact-links";
import { txDb } from "@/lib/domain/tx";

/**
 * D-068. One entry's own acts beside its words: correct its topics, line of
 * business and type; take the tagging pass's suggestions; save words and approve them in one
 * act; and retire it as replaced by a newer entry. Tags and type are recorded as events and
 * never send an entry back to review; the words are what an approval covers.
 */

export type ActResult = { ok: true; message: string } | { ok: false; message: string };

/** Topics or lines of business set to exactly `values`. The bulk change's rules, for one entry. */
export function setEntryTags(db: Db, input: { content_item_id: string; field: TagField; values: string[]; actor_id: string }): ActResult {
  const item = db.select().from(content_items).where(eq(content_items.content_item_id, input.content_item_id)).get();
  if (!item) return { ok: false, message: "No such library item." };
  const before = input.field === "topic" ? item.domain_tags : item.line_of_business_tags;
  const want = [...new Set(input.values)];
  const unknown = want.find((v) => !TAG_VALUES[input.field].includes(v));
  if (unknown) return { ok: false, message: `"${unknown}" is not one of the ${input.field === "topic" ? "topics" : "lines of business"}.` };
  const add = want.filter((v) => !before.includes(v));
  const remove = before.filter((v) => !want.includes(v));
  if (!add.length && !remove.length) return { ok: false, message: "Nothing changed." };
  const r = bulkRetag(db, { ids: [item.content_item_id], field: input.field, add, remove, actor_id: input.actor_id });
  return r.ok ? { ok: true, message: input.field === "topic" ? "Topics saved." : "Line of business saved." } : r;
}

/** Content types a person can pick. A document stays a document: its file is the source. */
export const SETTABLE_TYPES = CONTENT_TYPE.filter((t) => t !== "attachment" && t !== "source_document");

export function setEntryType(db: Db, input: { content_item_id: string; content_type: string; actor_id: string }): ActResult {
  if (!input.actor_id.trim()) return { ok: false, message: "A person has to make this change." };
  const item = db.select().from(content_items).where(eq(content_items.content_item_id, input.content_item_id)).get();
  if (!item) return { ok: false, message: "No such library item." };
  if (!(SETTABLE_TYPES as readonly string[]).includes(item.content_type) || !(SETTABLE_TYPES as readonly string[]).includes(input.content_type)) {
    return { ok: false, message: "A document's type comes from its file." };
  }
  if (item.content_type === input.content_type) return { ok: false, message: "Nothing changed." };
  const at = new Date().toISOString();
  const set_in_app = { ...((item.metadata.set_in_app as Record<string, SetInApp> | undefined) ?? {}), content_type: { at, by: input.actor_id } };
  db.transaction((tx) => {
    tx.update(content_items)
      .set({ content_type: input.content_type as (typeof CONTENT_TYPE)[number], metadata: { ...item.metadata, set_in_app } })
      .where(eq(content_items.content_item_id, item.content_item_id))
      .run();
    // The type decides whether the entry is an answer the Facts registry counts.
    refreshAnswerLinks(txDb(tx), [item.content_item_id]);
    recordEvent(tx, {
      correlation_id: `content-retag-${item.content_item_id}`,
      event_type: "content.retagged",
      previous_state: item.content_type,
      new_state: input.content_type,
      actor_type: "user",
      actor_id: input.actor_id,
      related_object_type: "content_item",
      related_object_id: item.content_item_id,
      metadata: { field: "content_type", before: [item.content_type], after: [input.content_type], title: item.title, set_in_app_before: inAppOf(item.metadata, "content_type") },
    });
  });
  return { ok: true, message: "Type saved." };
}

/**
 * One entry's next recheck date and its own cadence, set in place. The date goes through
 * the bulk change's rules (one event, `content.review_date_set`); the cadence is its own event
 * with both sides. `undefined` leaves a field as it is; `null` clears it (the cadence falls
 * back to the policy's for the entry's topics).
 */
export function setEntryRecheck(db: Db, input: { content_item_id: string; date?: string | null; cadence?: string | null; actor_id: string; correlation_id?: string }): ActResult & { batch_id?: string } {
  if (!input.actor_id.trim()) return { ok: false, message: "A person has to make this change." };
  const item = db.select().from(content_items).where(eq(content_items.content_item_id, input.content_item_id)).get();
  if (!item) return { ok: false, message: "No such library item." };
  if (item.content_type === "attachment") return { ok: false, message: "A document renews from its valid-through date." };
  const cadence = input.cadence === undefined ? undefined : input.cadence || null;
  if (cadence && !isEntryCycleChoice(cadence)) return { ok: false, message: "Pick how often it is rechecked." };
  // D-576: an entry on Never has no next date, so setting Never clears a stored one (its event keeps it for Undo).
  if (cadence === NEVER && input.date) return { ok: false, message: "An entry on Never has no next recheck date." };
  // D-576: a stored next date moves with a new cycle, counted from the last review, so the date shown is the cycle's.
  // Setting Never clears it. Both go in the same batch as the cycle, so Undo puts the date back too.
  const moved = cadence !== undefined && cadence !== NEVER && cadence !== (item.review_cadence ?? null) && !!item.next_review_due_at && !!item.last_reviewed_at;
  const date =
    input.date !== undefined
      ? input.date || null
      : cadence === NEVER && item.next_review_due_at
        ? null
        : moved
          ? nextRecheckAfter(item.last_reviewed_at!, item.domain_tags, cadence)!.slice(0, 10)
          : undefined;
  if (date && (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(new Date(reviewDateIso(date)).getTime()))) return { ok: false, message: "Choose a date." };
  const next = date === undefined ? undefined : date ? reviewDateIso(date) : null;
  const dateChanges = next !== undefined && next !== (item.next_review_due_at ?? null);
  const cadenceChanges = cadence !== undefined && cadence !== (item.review_cadence ?? null);
  if (!dateChanges && !cadenceChanges) return { ok: false, message: "Nothing changed." };
  db.transaction(() => {
    if (dateChanges) bulkSetReviewDate(db, { ids: [item.content_item_id], date: date ?? null, actor_id: input.actor_id, batch_id: input.correlation_id });
    if (cadenceChanges) {
      const fresh = db.select({ metadata: content_items.metadata }).from(content_items).where(eq(content_items.content_item_id, item.content_item_id)).get()!;
      const at = new Date().toISOString();
      const set_in_app = { ...((fresh.metadata.set_in_app as Record<string, SetInApp> | undefined) ?? {}), review_cadence: { at, by: input.actor_id } };
      db.update(content_items)
        .set({ review_cadence: cadence as EntryCycleChoice | null, metadata: { ...fresh.metadata, set_in_app } })
        .where(eq(content_items.content_item_id, item.content_item_id))
        .run();
      recordEvent(db, {
        correlation_id: input.correlation_id ?? `content-recheck-${item.content_item_id}`,
        event_type: "content.review_cadence_set",
        previous_state: item.review_cadence ?? null,
        new_state: cadence,
        actor_type: "user",
        actor_id: input.actor_id,
        related_object_type: "content_item",
        related_object_id: item.content_item_id,
        metadata: { before: item.review_cadence ?? null, after: cadence, title: item.title, set_in_app_before: inAppOf(fresh.metadata, "review_cadence") },
      });
    }
  });
  const said = [dateChanges ? (input.date === undefined && next ? "The next recheck date moved with it." : next ? "Next recheck date saved." : "Next recheck date cleared.") : null, cadenceChanges ? (cadence === NEVER ? "It is not rechecked by date now." : cadence ? "Schedule saved." : "Schedule back to the policy's.") : null];
  // The schedule's words come first: the moved date follows from it.
  const words = input.date === undefined ? [said[1], said[0]] : said;
  return { ok: true, message: words.filter(Boolean).join(" "), ...(input.correlation_id ? { batch_id: input.correlation_id } : {}) };
}

/** What the tagging pass suggested that the entry doesn't carry yet. */
export function openSuggestions(item: { domain_tags: string[]; line_of_business_tags: string[]; metadata: unknown }): { topic: string | null; lob: string | null } {
  const e = (item.metadata as { enrichment?: { topic_suggestion?: { value: string } | null; lob_suggestion?: { value: string } | null } } | null)?.enrichment;
  const topic = e?.topic_suggestion?.value;
  const lob = e?.lob_suggestion?.value;
  return {
    topic: topic && topic !== "none" && TAG_VALUES.topic.includes(topic) && !item.domain_tags.includes(topic) ? topic : null,
    lob: lob && TAG_VALUES.lob.includes(lob) && !item.line_of_business_tags.includes(lob) ? lob : null,
  };
}

/** Adds the suggested topic and line of business (L-13 "Accept suggestions"). */
export function acceptSuggestions(db: Db, input: { content_item_id: string; actor_id: string }): ActResult {
  const item = db.select().from(content_items).where(eq(content_items.content_item_id, input.content_item_id)).get();
  if (!item) return { ok: false, message: "No such library item." };
  const s = openSuggestions(item);
  if (!s.topic && !s.lob) return { ok: false, message: "No suggestions left to take." };
  if (s.topic) {
    const r = bulkRetag(db, { ids: [item.content_item_id], field: "topic", add: [s.topic], actor_id: input.actor_id, reason: "Accepted the tagging pass's suggestion" });
    if (!r.ok) return r;
  }
  if (s.lob) {
    const r = bulkRetag(db, { ids: [item.content_item_id], field: "lob", add: [s.lob], actor_id: input.actor_id, reason: "Accepted the tagging pass's suggestion" });
    if (!r.ok) return r;
  }
  return { ok: true, message: "Suggestions added." };
}

/** The conditions of the entry's latest "approve with conditions" decision. */
export function approvalConditions(db: Db, content_item_id: string): string | null {
  const row = db
    .select({ note: verification_ledger.note })
    .from(verification_ledger)
    .where(and(eq(verification_ledger.content_item_id, content_item_id), eq(verification_ledger.to_trust_status, "approved_with_conditions")))
    .orderBy(desc(verification_ledger.at))
    .get();
  return conditionsFromNote(row?.note);
}

/** What a writer must honour when using the entry: its usage conditions, else its approval's. */
export function conditionsForUse(db: Db, item: { content_item_id: string; trust_status: string; usage_conditions: string | null }): string | null {
  return item.usage_conditions ?? (item.trust_status === "approved_with_conditions" ? approvalConditions(db, item.content_item_id) : null);
}

/**
 * New words on an approved entry, approved in the same act by the person who wrote them:
 * version n+1, then the approval it had (with its conditions) under their name. When the checks
 * block an approval without a reason, the words are saved and the entry stays in review.
 */
export function editAndApprove(
  db: Db,
  input: { content_item_id: string; title?: string; body: string; note?: string; base_version?: number; actor_id: string; via?: "ask"; related_object_id?: string },
): ActResult & { version?: number } {
  const before = db.select({ trust: content_items.trust_status }).from(content_items).where(eq(content_items.content_item_id, input.content_item_id)).get();
  if (!before) return { ok: false, message: "No such library item." };
  const was = before.trust;
  if (was !== "approved_trusted" && was !== "approved_with_conditions") return { ok: false, message: "Only an approved entry can be saved and approved in one step." };
  const conditions = was === "approved_with_conditions" ? approvalConditions(db, input.content_item_id) : null;
  const edited = editContentItem(db, {
    content_item_id: input.content_item_id,
    title: input.title,
    body: input.body,
    note: input.note,
    base_version: input.base_version,
    actor_id: input.actor_id,
    // Pressed on Ask's card: the version says so and names the card, which holds the words Ask's wording came from.
    ...(input.via ? { via: input.via, related_object_id: input.related_object_id } : {}),
  });
  if (!edited.ok) return edited;
  // The checks' flags on the new words need a person's reason, not this act's own note.
  if (!input.note?.trim() && beforeApprove(db, input.content_item_id)?.blocking) {
    return { ok: true, version: edited.version, message: `Saved as version ${edited.version}. It is in review: the checks flagged the new words, so approving needs a reason.` };
  }
  const approval = recordTrustDecisionCore(db, {
    content_item_id: input.content_item_id,
    choice: conditions ? "approve_conditions" : "approve_trusted",
    conditions,
    actor_id: input.actor_id,
    note: `Approved with the edit that made version ${edited.version}.${input.note?.trim() ? ` ${input.note.trim()}` : ""}`,
  });
  if (!approval.ok) return { ok: true, version: edited.version, message: `Saved as version ${edited.version}, and it is in review: ${approval.message}` };
  return { ok: true, version: edited.version, message: `Saved as version ${edited.version} and approved${conditions ? " with the same conditions" : ""}.` };
}

/**
 * Retires an entry as replaced by a newer one: superseded through the trust writer, with
 * the newer entry named in the note and linked from the entry, so drafting uses the newer one.
 */
export function replaceEntry(db: Db, input: { content_item_id: string; replacement_id: string; note?: string; actor_id: string }): ActResult {
  if (!input.actor_id.trim()) return { ok: false, message: "A named person records trust decisions." };
  if (input.content_item_id === input.replacement_id) return { ok: false, message: "Choose a different entry: an entry cannot replace itself." };
  const item = db.select().from(content_items).where(eq(content_items.content_item_id, input.content_item_id)).get();
  const newer = db.select().from(content_items).where(eq(content_items.content_item_id, input.replacement_id)).get();
  if (!item || !newer) return { ok: false, message: "No such library item." };
  if (isRetired(newer.trust_status)) return { ok: false, message: "That entry is retired itself. Choose one in use." };
  promoteContentItem(db, {
    content_item_id: item.content_item_id,
    to: "superseded",
    actor_id: input.actor_id,
    note: `Replaced by “${newer.title.trim()}”${/[.?!]$/.test(newer.title.trim()) ? "" : "."}${input.note?.trim() ? ` ${input.note.trim()}` : ""}`,
  });
  const fresh = db.select({ metadata: content_items.metadata }).from(content_items).where(eq(content_items.content_item_id, item.content_item_id)).get()!;
  db.update(content_items)
    .set({ metadata: { ...fresh.metadata, replaced_by: { id: newer.content_item_id, at: new Date().toISOString(), by: input.actor_id } } })
    .where(eq(content_items.content_item_id, item.content_item_id))
    .run();
  return { ok: true, message: "Marked replaced" };
}
