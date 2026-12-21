import { randomUUID } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { policy } from "@/config/policy";
import type { Db } from "@/lib/domain/db";
import { content_items, people, verification_ledger, workflow_events } from "@/lib/domain/schema";
import { promoteContentItem } from "@/lib/domain/trust";
import { ensureFts, indexContentItem, metadataTagText, tagText } from "@/lib/retrieve/fts";
import { assignContentOwner } from "./owner";
import { BULK_TRUST_CHOICES, BULK_TRUST_SPEC, TAG_FIELDS, TAG_VALUES, isApproval, type BulkTrustChoice, type TagField } from "./bulk-choices";
import { approvalHoldFrom, cleanupFlags, type CleanupSource } from "./cleanup";
import { beforeApproveMany } from "./before-approve";
import { NO_REASON } from "@/lib/domain/reasons";
import { CONDITIONS_PREFIX } from "./trust-decision";
import { recordEvent } from "@/lib/domain/events";
import { refreshAnswerLinks } from "@/lib/library/fact-links";
import { txDb } from "@/lib/domain/tx";
import { recheckDayIso } from "@/lib/library/recheck-day";

export { BULK_TRUST_CHOICES, BULK_TRUST_SPEC, TAG_FIELDS, isApproval, type BulkTrustChoice, type TagField };

/**
 * D-048. The same change across many library entries at once. Every entry still gets its own
 * row and its own event under the person who made the change, exactly as a one-entry change
 * writes it; the events of one bulk change share a correlation id (the batch), so the change
 * reads as one act in the log and the reversible parts can be undone together.
 *
 * Reversible from the toast: owner, topics, line of business, the next review date, and a
 * trust decision (D-049: a reversing ledger row that puts back what the decision replaced).
 * Text is not undone this way; the version history keeps every word.
 */

export type BulkResult =
  | { ok: true; batch_id: string; changed: number; skipped: number; message: string }
  | { ok: false; message: string };

/** The "bulk-" prefix is load-bearing: library_bulk_undo sends these ids to undoBulkChange and any other id to undoKeeping. Change both together. */
export const newBatchId = () => `bulk-${randomUUID()}`;


/** A person's change to a field an import also writes. The import keeps the column when this is set. */
export interface SetInApp {
  at: string;
  by: string;
}

/** The mark a field carried before a change, kept on its event so Undo this turn can put it back exactly (WO-ask, slice B). */
export const inAppOf = (metadata: unknown, field: string): SetInApp | null => ((metadata as { set_in_app?: Record<string, SetInApp> } | null)?.set_in_app?.[field] ?? null);

const entries = (n: number) => `${n.toLocaleString("en-US")} ${n === 1 ? "entry" : "entries"}`;
const skippedText = (n: number, why: string) => (n ? ` ${entries(n)} ${why}.` : "");

function load(db: Db, ids: string[]) {
  const unique = [...new Set(ids)];
  const rows: Array<typeof content_items.$inferSelect> = [];
  for (let i = 0; i < unique.length; i += 500) rows.push(...db.select().from(content_items).where(inArray(content_items.content_item_id, unique.slice(i, i + 500))).all());
  return rows;
}

function check(ids: string[], actor_id: string): string | null {
  if (!actor_id.trim()) return "A person has to make this change.";
  if (!ids.length) return "Choose the entries to change.";
  return null;
}

export function bulkAssignOwner(db: Db, input: { ids: string[]; owner_id: string | null; actor_id: string; reason?: string }): BulkResult {
  const refused = check(input.ids, input.actor_id);
  if (refused) return { ok: false, message: refused };
  const owner = input.owner_id?.trim() || null;
  const person = owner ? db.select({ name: people.name }).from(people).where(eq(people.person_id, owner)).get() : null;
  if (owner && !person) return { ok: false, message: "That person is not in the roster." };
  const batch_id = newBatchId();
  let changed = 0;
  db.transaction(() => {
    for (const id of new Set(input.ids)) if (assignContentOwner(db, { content_item_id: id, owner_id: owner, actor_id: input.actor_id, reason: input.reason, batch_id }).ok) changed += 1;
  });
  const skipped = new Set(input.ids).size - changed;
  if (!changed) return { ok: false, message: owner ? `${person!.name} is already the expert on ${skipped === 1 ? "it" : "all of them"}.` : "None of them has an expert to clear." };
  return { ok: true, batch_id, changed, skipped, message: `${owner ? `${person!.name} is the expert on` : "Expert cleared on"} ${entries(changed)}.${skippedText(skipped, "already had that expert")}` };
}

export function bulkRetag(db: Db, input: { ids: string[]; field: TagField; add?: string[]; remove?: string[]; actor_id: string; reason?: string }): BulkResult {
  const refused = check(input.ids, input.actor_id);
  if (refused) return { ok: false, message: refused };
  const add = [...new Set(input.add ?? [])];
  const remove = new Set(input.remove ?? []);
  if (!add.length && !remove.size) return { ok: false, message: "Choose what to add or remove." };
  const unknown = [...add, ...remove].find((v) => !TAG_VALUES[input.field].includes(v));
  if (unknown) return { ok: false, message: `"${unknown}" is not one of the ${input.field === "topic" ? "topics" : "lines of business"}.` };
  if (add.some((v) => remove.has(v))) return { ok: false, message: "The same value cannot be added and removed." };

  const column = TAG_FIELDS[input.field];
  const batch_id = newBatchId();
  const at = new Date().toISOString();
  const rows = load(db, input.ids);
  const reindex: Array<typeof content_items.$inferSelect> = [];
  db.transaction((tx) => {
    for (const item of rows) {
      const before = item[column] ?? [];
      const after = [...before.filter((v) => !remove.has(v)), ...add.filter((v) => !before.includes(v))];
      if (after.length === before.length && after.every((v, i) => v === before[i])) continue;
      const set_in_app = { ...((item.metadata.set_in_app as Record<string, SetInApp> | undefined) ?? {}), [column]: { at, by: input.actor_id } };
      const metadata = { ...item.metadata, set_in_app };
      tx.update(content_items).set({ [column]: after, metadata }).where(eq(content_items.content_item_id, item.content_item_id)).run();
      recordEvent(tx, {
        correlation_id: batch_id,
        event_type: "content.retagged",
        previous_state: before.join(",") || null,
        new_state: after.join(",") || null,
        actor_type: "user",
        actor_id: input.actor_id,
        reason: input.reason?.trim() || null,
        related_object_type: "content_item",
        related_object_id: item.content_item_id,
        metadata: { batch_id, field: column, before, after, title: item.title, set_in_app_before: inAppOf(item.metadata, column) },
      });
      reindex.push({ ...item, [column]: after, metadata });
    }
  });
  indexTags(db, reindex);
  const skipped = rows.length - reindex.length;
  if (!reindex.length) return { ok: false, message: "Nothing changed: every entry already reads that way." };
  return { ok: true, batch_id, changed: reindex.length, skipped, message: `Changed ${entries(reindex.length)}.${skippedText(skipped, "already read that way")}` };
}

/** Tags are part of what search matches, so a retagged entry is indexed again. */
function indexTags(db: Db, rows: Array<typeof content_items.$inferSelect>) {
  if (!rows.length) return;
  ensureFts(db);
  for (const r of rows) indexContentItem(db, { content_item_id: r.content_item_id, title: r.title, body: r.content_text_or_reference, tags: tagText(metadataTagText(r.metadata), r.line_of_business_tags, r.domain_tags) });
}

/** `YYYY-MM-DD` at noon UTC, so the day reads the same in every US time zone. */
export const reviewDateIso = recheckDayIso;

export function bulkSetReviewDate(db: Db, input: { ids: string[]; date: string | null; actor_id: string; reason?: string; batch_id?: string }): BulkResult {
  const refused = check(input.ids, input.actor_id);
  if (refused) return { ok: false, message: refused };
  if (input.date !== null && (!/^\d{4}-\d{2}-\d{2}$/.test(input.date) || Number.isNaN(new Date(reviewDateIso(input.date)).getTime()))) return { ok: false, message: "Choose a date." };
  const next = input.date ? reviewDateIso(input.date) : null;
  // A caller's own batch (a keeping batch, D-576) keeps the date with the rest of its Undo.
  const batch_id = input.batch_id ?? newBatchId();
  const at = new Date().toISOString();
  const rows = load(db, input.ids);
  let changed = 0;
  db.transaction((tx) => {
    for (const item of rows) {
      if ((item.next_review_due_at ?? null) === next) continue;
      // D-576: an entry on Never has no next date; a bulk date leaves it as it is.
      if (next && item.review_cadence === "never") continue;
      const set_in_app = { ...((item.metadata.set_in_app as Record<string, SetInApp> | undefined) ?? {}), next_review_due_at: { at, by: input.actor_id } };
      tx.update(content_items).set({ next_review_due_at: next, metadata: { ...item.metadata, set_in_app } }).where(eq(content_items.content_item_id, item.content_item_id)).run();
      recordEvent(tx, {
        correlation_id: batch_id,
        event_type: "content.review_date_set",
        previous_state: item.next_review_due_at ?? null,
        new_state: next,
        actor_type: "user",
        actor_id: input.actor_id,
        reason: input.reason?.trim() || null,
        related_object_type: "content_item",
        related_object_id: item.content_item_id,
        metadata: { batch_id, title: item.title, set_in_app_before: inAppOf(item.metadata, "next_review_due_at") },
      });
      changed += 1;
    }
  });
  const skipped = rows.length - changed;
  if (!changed) return { ok: false, message: "Nothing changed: every entry already has that date." };
  return { ok: true, batch_id, changed, skipped, message: `${next ? "Next review date set" : "Next review date cleared"} on ${entries(changed)}.${skippedText(skipped, "already had it")}` };
}

/**
 * Why an entry can't be approved in bulk, else null. Each is something a check found that a
 * person should read on the entry itself before vouching for it.
 */
function approvalHold(item: CleanupSource): string | null {
  return approvalHoldFrom(cleanupFlags(item));
}

export type BulkTrustResult =
  | { ok: true; batch_id: string; changed: number; skipped: number; held: Array<{ id: string; title: string; why: string }>; /** Past the cap: how many would change on the next press. */ left: number; message: string }
  | { ok: false; message: string; held?: Array<{ id: string; title: string; why: string }> };

/** The first blocking check, in plain words, for the list of entries left for their own page (D-380). */
function blockingWhy(flags: readonly { kind: string; verdict: string; claim_text: string }[]): string {
  const f = flags.find((x) => x.verdict === "blocked" || x.verdict === "red");
  if (!f) return "makes a claim the checks flag";
  if (f.kind === "d3_certification") return `certifications check: "${f.claim_text}" is not confirmed`;
  if (f.kind === "number_check") return `the facts list gives a different figure for "${f.claim_text}"`;
  return `the checks block the claim "${f.claim_text}"`;
}

export type Held = { id: string; title: string; why: string };

/** One trust decision on many entries under `batch_id`, in the caller's transaction, with the same holds for bulk and for Add (D-643). */
export function writeTrustBatch(
  db: Db,
  input: { ids: readonly string[]; choice: BulkTrustChoice; note?: string; conditions?: string; actor_id: string; batch_id: string; hold?: boolean; /** Change at most this many; the rest are counted as left. */ max?: number },
): { todo: Array<typeof content_items.$inferSelect>; held: Held[]; already: number; left: number } {
  const choice = input.choice;
  const spec = BULK_TRUST_SPEC[choice];
  const note = input.note?.trim() ?? "";
  const conditions = input.conditions?.trim() ?? "";
  const rows = load(db, [...input.ids]);
  // A batch's note is about the batch, so a flagged entry is left for its own page whatever it says (a list, never a refusal).
  const holding = isApproval(choice) && input.hold !== false;
  const checks = holding ? beforeApproveMany(db, rows) : new Map();
  const held: Held[] = [];
  const ready = rows.filter((item) => {
    if (item.trust_status === spec.to) return false;
    const check = checks.get(item.content_item_id);
    const why = holding ? (approvalHold(item) ?? (check?.blocking ? blockingWhy(check.flags) : null)) : null;
    if (why) held.push({ id: item.content_item_id, title: item.title, why });
    return !why;
  });
  const todo = input.max !== undefined ? ready.slice(0, input.max) : ready;
  const parts = [note || (spec.needs === "note" ? NO_REASON : ""), spec.needs === "conditions" ? `${CONDITIONS_PREFIX}${conditions}` : ""].filter(Boolean);
  for (const item of todo) promoteContentItem(db, { content_item_id: item.content_item_id, to: spec.to, actor_id: input.actor_id, note: parts.length ? parts.join("\n") : undefined, correlation_id: input.batch_id });
  return { todo, held, already: rows.length - ready.length - held.length, left: ready.length - todo.length };
}

export function bulkTrustDecision(
  db: Db,
  input: { ids: string[]; choice: string; note?: string; conditions?: string; actor_id: string; /** The review page shows the entry itself, so nothing is held back there. */ hold?: boolean },
): BulkTrustResult {
  const refused = check(input.ids, input.actor_id);
  if (refused) return { ok: false, message: refused };
  if (!(BULK_TRUST_CHOICES as readonly string[]).includes(input.choice)) return { ok: false, message: "Choose a decision." };
  const choice = input.choice as BulkTrustChoice;
  const spec = BULK_TRUST_SPEC[choice];
  const note = input.note?.trim() ?? "";
  const conditions = input.conditions?.trim() ?? "";
  if (spec.needs === "conditions" && !conditions) return { ok: false, message: "Approve with conditions needs the conditions." };
  const max = policy.library.bulk_approve_max.value;
  const unique = [...new Set(input.ids)];
  // One entry at a time is always allowed; the cap is for approving many at once.
  const capped = isApproval(choice) && unique.length > 1;
  if (capped && max <= 0) return { ok: false, message: "Approvals are recorded one entry at a time, on the entry's page." };

  const batch_id = newBatchId();
  const { todo, held, already, left } = db.transaction(() => writeTrustBatch(db, { ids: unique, choice, note, conditions, actor_id: input.actor_id, batch_id, hold: input.hold, ...(capped ? { max } : {}) }));
  if (!todo.length) return { ok: false, message: held.length ? `All ${entries(held.length)} need a look on each entry's page first.` : "Nothing changed: every entry already has that status.", held };
  return {
    ok: true,
    batch_id,
    changed: todo.length,
    skipped: already + held.length,
    held,
    left,
    message: `${spec.past} ${entries(todo.length)}.${skippedText(already, "already had that status")}${held.length ? ` ${held.length === 1 ? "1 needs a look on its" : `${held.length.toLocaleString("en-US")} need a look on their`} own page.` : ""}${left ? ` ${left === 1 ? "1 more is" : `${left.toLocaleString("en-US")} more are`} not approved yet. Select them and press again.` : ""}`,
  };
}

const UNDOABLE = ["content.owner_assigned", "content.retagged", "content.review_date_set", "content.trust_status_changed"] as const;
export const undoId = (batch_id: string) => `${batch_id}:undo`;

/** The kinds anyone signed in may change in bulk (D-554): who is the expert, and when it is next checked. */
const KEEPER_KINDS: ReadonlySet<string> = new Set(["content.owner_assigned", "content.review_date_set"]);

/** True when every undoable event in the batch is one anyone signed in could have made. */
export function keeperBatch(db: Db, batch_id: string): boolean {
  const kinds = db
    .selectDistinct({ t: workflow_events.event_type })
    .from(workflow_events)
    .where(and(eq(workflow_events.correlation_id, batch_id), inArray(workflow_events.event_type, [...UNDOABLE])))
    .all();
  return kinds.length > 0 && kinds.every((k) => KEEPER_KINDS.has(k.t));
}

/**
 * Puts back what one bulk change moved, entry by entry, as new events (the log stays
 * append-only). An entry someone changed again since keeps the later change.
 */
export function undoBulkChange(db: Db, input: { batch_id: string; actor_id: string; may_edit: boolean }): BulkResult {
  if (!input.actor_id.trim()) return { ok: false, message: "A person has to make this change." };
  if (!input.batch_id.startsWith("bulk-")) return { ok: false, message: "That is not a bulk change." };
  // D-554: anyone signed in sets experts and review dates, so anyone undoes a batch of only those. A batch with topics or trust decisions in it stays an editor's.
  if (!input.may_edit && !keeperBatch(db, input.batch_id)) return { ok: false, message: "Only an editor can undo a change to topics or trust decisions." };
  if (db.select({ s: workflow_events.sequence }).from(workflow_events).where(eq(workflow_events.correlation_id, undoId(input.batch_id))).get()) return { ok: false, message: "That change was already undone." };
  const events = db
    .select()
    .from(workflow_events)
    .where(and(eq(workflow_events.correlation_id, input.batch_id), inArray(workflow_events.event_type, [...UNDOABLE])))
    .all();
  if (!events.length) return { ok: false, message: "Nothing in that change can be undone here." };
  const rows = new Map(load(db, events.map((e) => e.related_object_id!)).map((r) => [r.content_item_id, r]));
  const batch_id = undoId(input.batch_id);
  const reindex: Array<typeof content_items.$inferSelect> = [];
  let changed = 0;
  db.transaction((tx) => {
    for (const e of events) {
      const item = rows.get(e.related_object_id!);
      if (!item) continue;
      const write = (set: Partial<typeof content_items.$inferInsert>, previous_state: string | null, new_state: string | null, metadata: Record<string, unknown>) => {
        tx.update(content_items).set(set).where(eq(content_items.content_item_id, item.content_item_id)).run();
        if ("trust_status" in set) refreshAnswerLinks(txDb(tx), [item.content_item_id]);
        recordEvent(tx, { correlation_id: batch_id, event_type: e.event_type, previous_state, new_state, actor_type: "user", actor_id: input.actor_id, reason: "Undid a change just made", related_object_type: "content_item", related_object_id: item.content_item_id, metadata: { ...metadata, undo_of: input.batch_id } });
        changed += 1;
      };
      if (e.event_type === "content.trust_status_changed") {
        // D-049: a decision undone straight after is a person's reversing record, with what it replaced put back.
        const saved = (e.metadata as { before?: { last_reviewed_at: string | null; approver_id: string | null; next_review_due_at: string | null; expert_hold?: unknown } }).before;
        if (!saved || item.trust_status !== e.new_state || !e.previous_state) continue;
        // An expert's hold the decision settled comes back with it.
        const { expert_hold, ...before } = saved;
        const held = expert_hold ? { metadata: { ...(item.metadata ?? {}), expert_hold } } : {};
        const prev = e.previous_state as typeof item.trust_status;
        const ledger = tx
          .insert(verification_ledger)
          .values({ content_item_id: item.content_item_id, from_trust_status: item.trust_status, to_trust_status: prev, actor_id: input.actor_id, note: "Undid the decision just recorded." })
          .returning()
          .get();
        write({ trust_status: prev, ...before, ...held }, item.trust_status, prev, { ledger_id: ledger.ledger_id });
      } else if (e.event_type === "content.owner_assigned") {
        if ((item.owner_id ?? null) !== (e.new_state ?? null)) continue;
        write({ owner_id: e.previous_state }, item.owner_id ?? null, e.previous_state, { previous_owner_id: item.owner_id ?? null, owner_id: e.previous_state });
      } else if (e.event_type === "content.review_date_set") {
        if ((item.next_review_due_at ?? null) !== (e.new_state ?? null)) continue;
        write({ next_review_due_at: e.previous_state }, item.next_review_due_at ?? null, e.previous_state, {});
      } else {
        const m = e.metadata as { field: "domain_tags" | "line_of_business_tags"; before: string[]; after: string[] };
        const now = item[m.field] ?? [];
        if (now.join(",") !== m.after.join(",")) continue;
        write({ [m.field]: m.before }, now.join(",") || null, m.before.join(",") || null, { field: m.field, before: now, after: m.before });
        reindex.push({ ...item, [m.field]: m.before });
      }
    }
  });
  indexTags(db, reindex);
  const kept = events.length - changed;
  if (!changed) return { ok: false, message: "Every entry was changed again since, so the later changes stay." };
  return { ok: true, batch_id, changed, skipped: kept, message: `Undone on ${entries(changed)}.${skippedText(kept, "changed again since and kept the later change")}` };
}
