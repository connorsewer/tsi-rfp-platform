import { and, eq, inArray } from "drizzle-orm";
import { createHmac, randomBytes } from "node:crypto";
import type { Db } from "@/lib/domain/db";
import { content_items, review_requests } from "@/lib/domain/schema";
import { createReviewRequest, hashToken, resolveReviewLink, reviewPath, type LinkState, type ReviewRequestRow } from "@/lib/review/review-links";
import { REVIEW_LINK_MAX } from "./bulk-choices";
import { nextRecheckAfter, rechecksDue, type RecheckItem } from "./review-cadence";
import { recordEvent } from "@/lib/domain/events";
import { peopleNames } from "@/lib/people/roster";
import { DAY_MS } from "@/lib/time/day";

/**
 * D-029. Recheck packets. Instead of the library holder rechecking every answer that comes
 * due (D-023), each owner gets one review link covering all of theirs. The packet is plain
 * review links (D-018), one per entry at its current version, whose tokens derive from one
 * packet token: entry i's token is HMAC-SHA256(key = packet, "entry:i"), base64url (D-125). The
 * packet link lists them and opens each on the usual review page (`/r/<packet>?entry=<i>`), with a
 * way back to the list. An entry's own link opens only that entry: it can't be turned back into
 * the packet or a sibling. Links made before D-125 used `<packet>.<i>` and still work. An
 * owner who approves an entry as still accurate has done the recheck, so its next date moves
 * on by the cadence. An edit is a new version and goes back to review (#13).
 * With email on (D-142) the act that makes the link emails it; otherwise the holder copies it.
 */

/** Marks a review link as a recheck, so recording it can restamp the date. */
export const RECHECK_ASK = "Recheck:";
/** A recheck packet never holds more than this many entries; the rest wait for next week's. */
const RECHECK_MAX = 25;
/** Most entries one packet link can carry (D-048: a bulk send from the Library uses the same link). */
export const PACKET_MAX = REVIEW_LINK_MAX;

/**
 * Entry i's own token (D-125). Keyed by the packet token, so holding an entry's link reveals
 * nothing about the packet or its other entries, while the packet still finds every entry.
 */
export const packetChildToken = (packet: string, i: number) => createHmac("sha256", packet).update(`entry:${i}`).digest("base64url");

/** Entry i as its packet shows it: the packet's link with the entry picked, so the list and Next stay a tap away. */
export const packetEntryPath = (packet: string, i: number) => `${reviewPath(packet)}?entry=${i}`;

/** Before D-125 an entry's token was the packet's plus a suffix. Links still out keep working. */
const legacyChildToken = (packet: string, i: number) => `${packet}.${i}`;

export interface OwnerPacket {
  owner_id: string;
  owner_name: string;
  items: RecheckItem[];
  /** Entries already out for recheck on an open link. */
  out: number;
}

/** Entries due for a recheck, grouped by the person who should recheck them, minus those already out. */
export function packetsToSend(db: Db, now: Date = new Date()): OwnerPacket[] {
  const due = rechecksDue(db, now).filter((i) => i.owner_id);
  if (!due.length) return [];
  const open = new Set(
    db
      .select({ target_id: review_requests.target_id, action: review_requests.requested_action, expires_at: review_requests.expires_at })
      .from(review_requests)
      .where(and(eq(review_requests.target_type, "content_item"), eq(review_requests.status, "open"), inArray(review_requests.target_id, due.map((d) => d.content_item_id))))
      .all()
      .filter((r) => r.action?.startsWith(RECHECK_ASK) && r.expires_at > now.toISOString())
      .map((r) => r.target_id),
  );
  const names = peopleNames(db);
  const byOwner = new Map<string, OwnerPacket>();
  for (const item of due) {
    const id = item.owner_id!;
    if (!names.has(id)) continue;
    const p = byOwner.get(id) ?? { owner_id: id, owner_name: names.get(id)!, items: [], out: 0 };
    if (open.has(item.content_item_id)) p.out += 1;
    else p.items.push(item);
    byOwner.set(id, p);
  }
  return [...byOwner.values()].filter((p) => p.items.length > 0).sort((a, b) => b.items.length - a.items.length || a.owner_name.localeCompare(b.owner_name));
}

export type PacketResult = { ok: true; token: string; path: string; count: number; review_ids: string[]; expires_at: string | null } | { ok: false; message: string };

/** One link for one owner covering every entry of theirs that is due. The token is returned once. */
export function createRecheckPacket(db: Db, input: { owner_id: string; requested_by: string; now?: Date }): PacketResult {
  const now = input.now ?? new Date();
  const packet = packetsToSend(db, now).find((p) => p.owner_id === input.owner_id);
  if (!packet) return { ok: false, message: "Nothing of theirs is due for a recheck, or it is already out on a link." };
  const items = packet.items.slice(0, RECHECK_MAX);
  return createReviewPacket(db, {
    content_item_ids: items.map((i) => i.content_item_id),
    reviewer_person_id: input.owner_id,
    requested_by: input.requested_by,
    ask: (i, n) => `${RECHECK_ASK} is this still accurate and deliverable? Approve it if it is still correct; edit it if something changed. It is ${i} of ${n} in your recheck packet.`,
    due_at: new Date(now.getTime() + 7 * DAY_MS).toISOString(),
    now,
  });
}

/**
 * One packet link for one reviewer over several entries, each its own D-018 review link at
 * its current version. D-048: the Library's bulk "Send for review" makes one of these.
 */
export function createReviewPacket(
  db: Db,
  input: { content_item_ids: string[]; reviewer_person_id: string; requested_by: string; ask: (index: number, count: number) => string; due_at?: string | null; now?: Date },
): PacketResult {
  const ids = [...new Set(input.content_item_ids)];
  if (!ids.length) return { ok: false, message: "Choose the entries to send." };
  if (ids.length > PACKET_MAX) return { ok: false, message: `One link carries up to ${PACKET_MAX} entries. ${ids.length} are picked.` };
  const token = randomBytes(32).toString("base64url");
  try {
    const review_ids: string[] = [];
    let expires_at: string | null = null;
    const made = db.transaction(() => {
      ids.forEach((id, i) => {
        const r = createReviewRequest(db, {
          target_type: "content_item",
          target_id: id,
          reviewer_person_id: input.reviewer_person_id,
          requested_by: input.requested_by,
          requested_action: input.ask(i + 1, ids.length),
          due_at: input.due_at ?? null,
          now: input.now,
        });
        if (!r.ok) throw new Error(r.message);
        review_ids.push(r.request.review_id);
        expires_at = r.request.expires_at;
        // Re-key the link to the packet's derived token, so one packet link reaches every entry.
        db.update(review_requests).set({ token_hash: hashToken(packetChildToken(token, i + 1)) }).where(eq(review_requests.review_id, r.request.review_id)).run();
      });
      return ids.length;
    });
    return { ok: true, token, path: reviewPath(token), count: made, review_ids, expires_at };
  } catch (err) {
    return { ok: false, message: (err as Error).message };
  }
}

export interface PacketEntry {
  index: number;
  token: string;
  title: string;
  link: LinkState;
  /** Where this entry opens, when it isn't `?entry=<index>` on the packet's link (an expert's one link names it by its id). */
  path?: string;
}

/**
 * The entries behind a packet link, in order, each with its own link state. Empty when it isn't
 * one. The first entry says which scheme the packet was made with: D-125's HMAC or the legacy suffix.
 */
export function packetEntries(db: Db, packet: string, now: Date = new Date()): PacketEntry[] {
  if (!packet || packet.length < 20) return [];
  const derive = [packetChildToken, legacyChildToken].find((d) => resolveReviewLink(db, d(packet, 1), now).state !== "unknown");
  if (!derive) return [];
  const out: PacketEntry[] = [];
  for (let i = 1; i <= PACKET_MAX; i++) {
    const token = derive(packet, i);
    const link = resolveReviewLink(db, token, now);
    if (link.state === "unknown") break;
    const title = db.select({ title: content_items.title }).from(content_items).where(eq(content_items.content_item_id, link.request.target_id)).get()?.title ?? "Library entry";
    out.push({ index: i, token, title, link });
  }
  return out;
}

/**
 * Called when a review is recorded. An owner approving an entry through a recheck link has
 * rechecked it: the next date moves on by the cadence, with an event saying so. Trust is
 * untouched; an edit wrote a new version, which goes back to review instead.
 */
export function afterRecheckReview(db: Db, request: ReviewRequestRow, now: Date = new Date()): void {
  if (request.target_type !== "content_item" || !request.requested_action?.startsWith(RECHECK_ASK)) return;
  if (request.action !== "approve_accurate" && request.action !== "approve_with_conditions") return;
  const item = db.select().from(content_items).where(eq(content_items.content_item_id, request.target_id)).get();
  if (!item || !["approved_trusted", "approved_with_conditions", "reference_only"].includes(item.trust_status)) return;
  const next = nextRecheckAfter(now.toISOString(), item.domain_tags, item.review_cadence);
  // D-071: a plain approval is the review, so it is the last review too. Conditions
  // change what writers may do, so an approval with conditions waits for the owner's decision.
  db.update(content_items)
    .set({ next_review_due_at: next, ...(request.action === "approve_accurate" ? { last_reviewed_at: now.toISOString() } : {}) })
    .where(eq(content_items.content_item_id, item.content_item_id))
    .run();
  recordEvent(db, {
    correlation_id: request.review_id,
    rfp_id: null,
    event_type: "content.rechecked",
    actor_type: "user",
    actor_id: request.reviewer_person_id,
    previous_state: item.next_review_due_at,
    new_state: next,
    reason: "Rechecked through a review link",
    related_object_type: "content_item",
    related_object_id: item.content_item_id,
    metadata: { review_id: request.review_id, via: "review_link", action: request.action },
  });
}
