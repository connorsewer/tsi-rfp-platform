import { eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { content_items } from "@/lib/domain/schema";
import { recordEvent } from "@/lib/domain/events";
import { inAppOf, type SetInApp } from "./bulk";
import { tsiDay } from "@/lib/time/days";
import { recheckDueIso } from "@/lib/library/recheck-day";

/**
 * D-213. A library document's own facts, corrected on its page: the date it is good through, the
 * entity it is for, and the person it is about. The importer reads all three from the file's name,
 * so a wrong name marks a good certificate expired, or files a TSI Canada form as TSI's. A date set
 * here sets the recheck date with it, and an expiry the importer set (the document's trust is still
 * the importer's) follows the new date, as a re-import would. A re-import keeps all three
 * (`metadata.set_in_app`).
 */

export const DOCUMENT_ENTITIES = ["TSI", "TSI Canada"] as const;
export type DocumentEntity = (typeof DOCUMENT_ENTITIES)[number];

/** Statuses only the importer sets on a document; any other was a person's decision, and a date never changes it. */
const MACHINE_TRUST = new Set(["imported_unreviewed", "stale"]);
/** The line of business the importer gives a document of each entity. */
const ENTITY_LOB: Record<DocumentEntity, string> = { TSI: "OTHER", "TSI Canada": "TSI_CANADA" };

export interface DocumentDetailsInput {
  content_item_id: string;
  /** `YYYY-MM-DD`, null to clear, undefined to keep. */
  valid_through?: string | null;
  entity?: DocumentEntity;
  /** Null or blank clears it; undefined keeps it. */
  person?: string | null;
  actor_id: string;
  /** Today, `YYYY-MM-DD`, for whether the date has passed. */
  today?: string;
}

/** What a document's fields read, before or after, as the event keeps them for Undo this turn. */
export interface DocumentSide {
  valid_through: string | null;
  entity: string | null;
  person: string | null;
  review_due_basis: string | null;
  next_review_due_at: string | null;
  line_of_business_tags: string[];
  trust_status: string;
  set_in_app: Record<string, SetInApp | null>;
}

const FIELDS = ["valid_through", "entity", "person"] as const;
type Field = (typeof FIELDS)[number];
const DAY = /^\d{4}-\d{2}-\d{2}$/;

export type DocumentDetailsPlan =
  | { ok: true; item: typeof content_items.$inferSelect; changed: Field[]; before: DocumentSide; after: DocumentSide }
  | { ok: false; message: string };

function sideOf(item: typeof content_items.$inferSelect): DocumentSide {
  const m = item.metadata as Record<string, unknown>;
  return {
    valid_through: (m.valid_through as string | null) ?? null,
    entity: (m.entity as string | null) ?? null,
    person: (m.person as string | null) ?? null,
    review_due_basis: (m.review_due_basis as string | null) ?? null,
    next_review_due_at: item.next_review_due_at ?? null,
    line_of_business_tags: item.line_of_business_tags,
    trust_status: item.trust_status,
    set_in_app: Object.fromEntries(FIELDS.map((f) => [f, inAppOf(m, f)])),
  };
}

/** What a save would change, without writing anything: Ask's card shows it before anyone presses. */
export function planDocumentDetails(db: Db, input: Omit<DocumentDetailsInput, "actor_id"> & { actor_id?: string }): DocumentDetailsPlan {
  const item = db.select().from(content_items).where(eq(content_items.content_item_id, input.content_item_id)).get();
  if (!item) return { ok: false, message: "No such library item." };
  if (item.origin !== "document_library" || !(item.metadata as { file?: unknown }).file) return { ok: false, message: "Only a document on a library shelf has these details." };
  const valid_through = input.valid_through === undefined ? undefined : input.valid_through?.trim() || null;
  if (valid_through && (!DAY.test(valid_through) || Number.isNaN(Date.parse(`${valid_through}T00:00:00Z`)))) return { ok: false, message: "Choose the date it is good through." };
  if (input.entity !== undefined && !(DOCUMENT_ENTITIES as readonly string[]).includes(input.entity)) return { ok: false, message: "Choose TSI or TSI Canada." };
  const person = input.person === undefined ? undefined : input.person?.trim().replace(/\s+/g, " ") || null;

  const before = sideOf(item);
  const wanted: Partial<Record<Field, string | null>> = { valid_through, entity: input.entity, person };
  const changed = FIELDS.filter((f) => wanted[f] !== undefined && wanted[f] !== before[f]);
  if (!changed.length) return { ok: false, message: "Nothing changed." };

  const after: DocumentSide = { ...before, set_in_app: { ...before.set_in_app } };
  const mark: SetInApp = { at: new Date().toISOString(), by: input.actor_id ?? "" };
  for (const f of changed) {
    after[f] = wanted[f] ?? null;
    after.set_in_app[f] = mark;
  }
  if (changed.includes("valid_through")) {
    const year = (item.metadata as { year?: number | null }).year ?? null;
    after.next_review_due_at = recheckDueIso(after.valid_through ?? (year ? `${year}-12-31` : null));
    after.review_due_basis = after.valid_through ? "valid-through date set in the app" : year ? "end of the year in the filename" : null;
    // An expiry the importer set follows the date, as a re-import would; a person's trust decision stands.
    if (MACHINE_TRUST.has(item.trust_status)) {
      const today = input.today ?? tsiDay();
      after.trust_status = after.valid_through && after.valid_through < today ? "stale" : "imported_unreviewed";
    }
  }
  // The importer's line of business for the entity follows it; one a person set stays.
  if (changed.includes("entity") && !inAppOf(item.metadata, "line_of_business_tags")) {
    const was = ENTITY_LOB[before.entity as DocumentEntity];
    if (was && before.line_of_business_tags.length === 1 && before.line_of_business_tags[0] === was) after.line_of_business_tags = [ENTITY_LOB[after.entity as DocumentEntity]];
  }
  return { ok: true, item, changed, before, after };
}

/** The document's row as a side reads: its metadata fields, marks and columns. */
export function documentRowFor(item: typeof content_items.$inferSelect, side: DocumentSide) {
  const m = { ...(item.metadata as Record<string, unknown>) };
  // An empty field is no key at all, as the import writes it, so a reverse leaves the row byte for byte as it was.
  for (const f of [...FIELDS, "review_due_basis"] as const) {
    if (side[f] === null) delete m[f];
    else m[f] = side[f];
  }
  const marks = { ...((m.set_in_app as Record<string, SetInApp> | undefined) ?? {}) };
  for (const f of FIELDS) {
    const v = side.set_in_app[f];
    if (v) marks[f] = v;
    else delete marks[f];
  }
  delete m.set_in_app;
  return {
    metadata: Object.keys(marks).length ? { ...m, set_in_app: marks } : m,
    next_review_due_at: side.next_review_due_at,
    line_of_business_tags: side.line_of_business_tags,
    trust_status: side.trust_status as typeof item.trust_status,
  };
}

/** The row as a side reads now, for Undo this turn to check nothing has moved since. */
export const sideNow = sideOf;

export type DocumentDetailsResult = { ok: true; message: string } | { ok: false; message: string };

const WORDS: Record<Field, string> = { valid_through: "valid-through date", entity: "entity", person: "person" };

/** "Valid-through date and entity saved." */
const savedLine = (changed: readonly Field[]) => {
  const words = changed.map((f) => WORDS[f]);
  const list = words.length === 1 ? words[0] : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`;
  return `${list.charAt(0).toUpperCase()}${list.slice(1)} saved.`;
};

export function setDocumentDetails(db: Db, input: DocumentDetailsInput): DocumentDetailsResult {
  if (!input.actor_id.trim()) return { ok: false, message: "A person has to make this change." };
  const plan = planDocumentDetails(db, input);
  if (!plan.ok) return plan;
  const { item, changed, before, after } = plan;
  db.transaction((tx) => {
    tx.update(content_items).set(documentRowFor(item, after)).where(eq(content_items.content_item_id, item.content_item_id)).run();
    recordEvent(tx, {
      correlation_id: `content-document-${item.content_item_id}`,
      event_type: "content.document_details_set",
      previous_state: before.valid_through,
      new_state: after.valid_through,
      actor_type: "user",
      actor_id: input.actor_id,
      related_object_type: "content_item",
      related_object_id: item.content_item_id,
      metadata: { title: item.title, changed, before, after },
    });
  });
  const expiry = after.trust_status !== before.trust_status ? (after.trust_status === "stale" ? " That date has passed, so it reads as expired." : " It no longer reads as expired.") : "";
  return { ok: true, message: `${savedLine(changed)}${expiry}` };
}
