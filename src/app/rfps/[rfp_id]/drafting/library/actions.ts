"use server";

import { revalidatePath } from "next/cache";
import { endOfDayOrNull } from "@/lib/time/zone";
import { getDb } from "@/lib/domain/db";
import { createReviewRequest } from "@/lib/review/review-links";
import { createReviewPacket } from "@/lib/library/recheck-packets";
import { content_items, people } from "@/lib/domain/schema";
import { inArray } from "drizzle-orm";
import { acting } from "@/lib/shell/me";
import { emailLink, linkNote, type EmailOutcome } from "@/lib/email/send";

export interface SendForReviewResult {
  ok: boolean;
  message: string;
  /** One link per item that got a request, shown once: tokens are never stored in clear. */
  links?: Array<{ content_item_id: string; path: string }>;
  failed?: Array<{ content_item_id: string; message: string }>;
  /** Audit W-15: one packet link per owner, each shown once. */
  packets?: Array<{ reviewer: string; path: string; count: number; emailed?: boolean }>;
}

/** D-142. One line for several emails: who got them, or why the links are to paste. */
function emailNote(outcomes: EmailOutcome[], pasteNote: string): string {
  const sent = [...new Set(outcomes.flatMap((o) => (o.sent ? [o.to] : [])))];
  const not = outcomes.find((o) => !o.sent);
  if (!not) return sent.length ? `Emailed to ${sent.join(", ")}.` : pasteNote;
  return sent.length ? `Emailed to ${sent.join(", ")}. ${linkNote(not, pasteNote)}` : linkNote(not, pasteNote);
}

/**
 * write-library-used.md "Send for review". One review request per library item (D-018
 * links, target content_item). With email on (D-142) each link is emailed. It never changes trust_status: promotion
 * stays a person's act in the library's review (rule 12).
 */
export async function sendForReview(rfp_id: string, input: { content_item_ids: string[]; reviewer_person_id: string; due_at?: string; note: string }): Promise<SendForReviewResult> {
  const note = input.note.trim();
  if (!input.content_item_ids.length) return { ok: false, message: "Select items to send." };
  if (!input.reviewer_person_id) return { ok: false, message: "Choose a reviewer." };
  if (!note) return { ok: false, message: "Say what the reviewer should check." };
  const due = endOfDayOrNull(input.due_at);
  const db = getDb();
  const links: NonNullable<SendForReviewResult["links"]> = [];
  const failed: NonNullable<SendForReviewResult["failed"]> = [];
  const mailed: EmailOutcome[] = [];
  const requested_by = await acting();
  const titles = new Map(db.select({ id: content_items.content_item_id, title: content_items.title }).from(content_items).where(inArray(content_items.content_item_id, input.content_item_ids)).all().map((t) => [t.id, t.title] as const));
  for (const id of input.content_item_ids) {
    const r = createReviewRequest(db, { target_type: "content_item", target_id: id, reviewer_person_id: input.reviewer_person_id, requested_by, requested_action: note, due_at: due });
    if (r.ok) {
      links.push({ content_item_id: id, path: r.path });
      mailed.push(await emailLink(db, { kind: "library_review", person_id: input.reviewer_person_id, path: r.path, requested_by, review_ids: [r.request.review_id], due_at: due, expires_at: r.request.expires_at, topic: titles.get(id) }));
    } else failed.push({ content_item_id: id, message: r.message });
  }
  revalidatePath(`/rfps/${rfp_id}`, "layout");
  const n = links.length;
  return {
    ok: n > 0,
    message: n ? `${n} ${n === 1 ? "item" : "items"} sent for review. ${emailNote(mailed, "Nothing was emailed.")}` : (failed[0]?.message ?? "Nothing was sent for review."),
    links,
    failed,
  };
}

/**
 * Audit W-15. Each entry goes to its own owner: one packet link per owner (D-048 packets),
 * the note carried on every entry. Entries with no owner go to `fallback_person_id` when
 * one is given, and are left out otherwise. With email on (D-142) each owner gets theirs by email. Never changes trust.
 */
export async function sendToOwners(
  rfp_id: string,
  input: { content_item_ids: string[]; fallback_person_id?: string; due_at?: string; note: string },
): Promise<SendForReviewResult> {
  const note = input.note.trim().replace(/\.?$/, ".");
  if (!input.content_item_ids.length) return { ok: false, message: "Select items to send." };
  if (note === ".") return { ok: false, message: "Say what the owners should check." };
  const db = getDb();
  const items = db.select({ id: content_items.content_item_id, owner_id: content_items.owner_id }).from(content_items).where(inArray(content_items.content_item_id, input.content_item_ids)).all();
  const byOwner = new Map<string, string[]>();
  let skipped = 0;
  for (const i of items) {
    const who = i.owner_id ?? input.fallback_person_id ?? null;
    if (!who) {
      skipped++;
      continue;
    }
    byOwner.set(who, [...(byOwner.get(who) ?? []), i.id]);
  }
  if (!byOwner.size) return { ok: false, message: "None of these has an owner. Choose someone to send them to." };
  const names = new Map(db.select({ id: people.person_id, name: people.name }).from(people).where(inArray(people.person_id, [...byOwner.keys()])).all().map((p) => [p.id, p.name] as const));
  const due = endOfDayOrNull(input.due_at);
  const packets: NonNullable<SendForReviewResult["packets"]> = [];
  const failed: string[] = [];
  const mailed: EmailOutcome[] = [];
  const requested_by = await acting();
  for (const [who, ids] of byOwner) {
    const r = createReviewPacket(db, { content_item_ids: ids, reviewer_person_id: who, requested_by, ask: (i, n) => (n > 1 ? `${note} It is ${i} of ${n} in this review.` : note), due_at: due });
    if (r.ok) {
      const m = await emailLink(db, { kind: "library_review", person_id: who, path: r.path, requested_by, review_ids: r.review_ids, count: r.count, due_at: due, expires_at: r.expires_at });
      mailed.push(m);
      packets.push({ reviewer: names.get(who) ?? "Owner", path: r.path, count: r.count, emailed: m.sent });
    } else failed.push(`${names.get(who) ?? "An owner"}: ${r.message}`);
  }
  revalidatePath(`/rfps/${rfp_id}`, "layout");
  const sent = packets.reduce((n, p) => n + p.count, 0);
  const tail = [skipped && `${skipped} with no owner ${skipped === 1 ? "was" : "were"} left out`, failed.length && `not sent: ${failed.join("; ")}`].filter(Boolean).join("; ");
  return {
    ok: packets.length > 0,
    message: packets.length
      ? `${sent} ${sent === 1 ? "entry" : "entries"} to ${packets.length} ${packets.length === 1 ? "owner" : "owners"}, one link each. ${emailNote(mailed, "Nothing was emailed.")}${tail ? ` ${tail.charAt(0).toUpperCase()}${tail.slice(1)}.` : ""}`
      : (failed[0] ?? "Nothing was sent for review."),
    packets,
  };
}
