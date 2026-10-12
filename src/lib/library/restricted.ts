import { eq, inArray } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { content_items } from "@/lib/domain/schema";
import { plainText } from "@/lib/text/rich";
import { recordEvent } from "@/lib/domain/events";

/**
 * D-141 (CE-1). A library answer can be marked restricted: a client reference with named
 * contacts, an answer carrying TSI's tax, licence or registration numbers, or a reference that
 * names a competitor. Connor's call (2026-09-25): drafts may still use one where the drafter
 * judges it fits the question, but every draft that cites one says so, on the answer and in its
 * checks, so the reviewer sees it before it goes out. The marker lives in `metadata.restricted`
 * (no migration); a person sets or lifts it on the entry, and an import keeps it.
 */

export const RESTRICTED_REASONS = ["client_contacts", "registration_ids", "competitor_reference"] as const;
export type RestrictedReason = (typeof RESTRICTED_REASONS)[number];

export interface Restricted {
  reasons: RestrictedReason[];
  by: string;
  at: string;
}

const REASON_WORDS: Record<RestrictedReason, string> = {
  client_contacts: "a client reference with named contacts",
  registration_ids: "tax, licence or registration numbers",
  competitor_reference: "a reference that names a competitor",
};

/** The reasons a person picks from, in the words the entry page shows. */
export const RESTRICTED_OPTIONS = RESTRICTED_REASONS.map((value) => ({ value, label: REASON_WORDS[value].charAt(0).toUpperCase() + REASON_WORDS[value].slice(1) }));

/** "a client reference with named contacts and tax, licence or registration numbers". */
export function restrictedWords(r: Pick<Restricted, "reasons">): string {
  const words = (r.reasons.length ? r.reasons : (["client_contacts"] as RestrictedReason[])).map((x) => REASON_WORDS[x]);
  return words.length === 1 ? words[0] : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`;
}

/** The marker on an entry's metadata, or null. */
export function restrictedOf(metadata: unknown): Restricted | null {
  const r = (metadata as { restricted?: unknown } | null)?.restricted;
  if (!r || typeof r !== "object") return null;
  const o = r as Partial<Restricted>;
  const reasons = Array.isArray(o.reasons) ? o.reasons.filter((x): x is RestrictedReason => (RESTRICTED_REASONS as readonly string[]).includes(x)) : [];
  return { reasons, by: String(o.by ?? ""), at: String(o.at ?? "") };
}

/** Which of these library ids are restricted, with their markers, titles and trust. Ids that aren't library rows are skipped. */
export function restrictedIds(db: Db, ids: readonly string[]): Map<string, Restricted & { title: string; trust_status: string }> {
  const out = new Map<string, Restricted & { title: string; trust_status: string }>();
  const unique = [...new Set(ids)];
  if (!unique.length) return out;
  const rows = db
    .select({ id: content_items.content_item_id, title: content_items.title, trust_status: content_items.trust_status, metadata: content_items.metadata })
    .from(content_items)
    .where(inArray(content_items.content_item_id, unique))
    .all();
  for (const row of rows) {
    const r = restrictedOf(row.metadata);
    if (r) out.set(row.id, { ...r, title: row.title, trust_status: row.trust_status });
  }
  return out;
}

export type RestrictResult = { ok: true; message: string } | { ok: false; message: string };

/** Mark an entry restricted, or lift the mark. One `content.restricted_set` event either way. */
export function setRestricted(
  db: Db,
  input: { content_item_id: string; restricted: boolean; reasons?: RestrictedReason[]; actor_id: string; correlation_id?: string; at?: string },
): RestrictResult {
  if (!input.actor_id.trim()) return { ok: false, message: "A person has to make this change." };
  const item = db.select().from(content_items).where(eq(content_items.content_item_id, input.content_item_id)).get();
  if (!item) return { ok: false, message: "No such library item." };
  const before = restrictedOf(item.metadata);
  const reasons: RestrictedReason[] = [...new Set<RestrictedReason>(input.reasons?.length ? input.reasons : (before?.reasons ?? ["client_contacts"]))];
  if (!input.restricted && !before) return { ok: false, message: "It isn't restricted." };
  if (input.restricted && before && before.reasons.length === reasons.length && reasons.every((x) => before.reasons.includes(x))) {
    return { ok: false, message: "It's already restricted." };
  }
  const at = input.at ?? new Date().toISOString();
  const rest: Record<string, unknown> = { ...item.metadata };
  delete rest.restricted;
  delete rest.restricted_lifted;
  // A lifted mark is remembered, so a re-import doesn't mark the entry again.
  const metadata = input.restricted ? { ...rest, restricted: { reasons, by: input.actor_id, at } satisfies Restricted } : { ...rest, restricted_lifted: { by: input.actor_id, at } };
  db.transaction((tx) => {
    tx.update(content_items).set({ metadata }).where(eq(content_items.content_item_id, item.content_item_id)).run();
    recordEvent(tx, {
      correlation_id: input.correlation_id ?? `content-restricted-${item.content_item_id}`,
      event_type: "content.restricted_set",
      previous_state: before ? "restricted" : "open",
      new_state: input.restricted ? "restricted" : "open",
      actor_type: "user",
      actor_id: input.actor_id,
      related_object_type: "content_item",
      related_object_id: item.content_item_id,
      metadata: {
        before: before?.reasons ?? [],
        after: input.restricted ? reasons : [],
        title: item.title,
        // The marks themselves, before and after, so Undo this turn puts back exactly what was there (WO-ask, slice B).
        marks_before: { restricted: item.metadata.restricted ?? null, restricted_lifted: item.metadata.restricted_lifted ?? null },
        marks_after: { restricted: (metadata as Record<string, unknown>).restricted ?? null, restricted_lifted: (metadata as Record<string, unknown>).restricted_lifted ?? null },
      },
    });
  });
  return { ok: true, message: input.restricted ? "Marked restricted. Drafts that cite it will say so." : "Restriction lifted." };
}

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;
const PHONE = /(?:\+?1[\s.-]?)?\(?\b\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}\b/;
const REFERENCE = /\breferences?\b|\bcontact (?:person|name)\b|\bpoint of contact\b/i;
const REGISTRATION = /\b(?:EIN|FEIN|tax(?:payer)? id(?:entification)?(?: number| no\.?)?|UEI|CAGE(?: code)?|DUNS|licen[cs]e (?:number|no\.?|#))\s*[:#]?\s*[A-Z0-9][A-Z0-9-]{3,}/i;

/**
 * A first read of whether an entry should be restricted, for the preview script's list and the
 * importer: an older client reference, a reference that carries a contact's email or phone, or
 * one of TSI's registration numbers. A person confirms; the rule never lifts a mark.
 */
export function restrictedReasonsIn(item: { title: string; content_text_or_reference: string; metadata: unknown }): RestrictedReason[] {
  const text = plainText(item.content_text_or_reference);
  const reasons: RestrictedReason[] = [];
  const older = !!(item.metadata as { older_reference?: unknown } | null)?.older_reference;
  if (older || (REFERENCE.test(`${item.title} ${text}`) && (EMAIL.test(text) || PHONE.test(text)))) reasons.push("client_contacts");
  if (REGISTRATION.test(text)) reasons.push("registration_ids");
  return reasons;
}
