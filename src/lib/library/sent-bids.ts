import { and, asc, eq, inArray, or } from "drizzle-orm";
import { appendEvent } from "@/lib/actions/events";
import type { Principal } from "@/lib/actions/principal";
import { reverses, withoutReversed, UNDID, type Reverser } from "@/lib/actions/reverse";
import type { Db } from "@/lib/domain/db";
import type { WorkflowEventRow } from "@/lib/domain/events";
import { rfp_opportunities, shipped_answers, workflow_events, zoho_rfp_records } from "@/lib/domain/schema";
import { liveReceipts } from "@/lib/export/receipts";
import { notDuplicate } from "@/lib/rfp/duplicates";
import { notPractice } from "@/lib/tour/practice-scope";
import { isAddedBid } from "./added-bid";
import { rfpsWithFinal } from "./final-pairs";
import { issuerNamedIn } from "./inbox";
import { DAY_MS } from "@/lib/time/day";
import { endOfDayIn, teamZone } from "@/lib/time/zone";
import { stepLateWords } from "@/lib/rfp/deadline-state";

/**
 * D-566 PR B. The bids TSI sent since the Library was seeded that the Library does not have yet, so From RFPs can say
 * how many to add and which. Read-only.
 *
 * Sent: the RFP's submission is confirmed (the CRM's Submitted, Won or Lost, or the bid submitted in Signet) or a receipt
 * is recorded, on the receipt's day, else the CRM's submission date, else its due date, on or after `LIBRARY_SEEDED_ON`.
 * In the Library: a sent proposal was added for that RFP. Zoom-out step 5: a receipt is no longer enough, since the
 * last edits are made in Word; a Signet bid with a receipt is listed until its final is added (`signet`).
 * Maybe added: a sent proposal for the same buyer within a week of the date that matched no RFP (the buyer typed
 * another way); it is listed apart, with the proposal's buyer and date, rather than as missing.
 * Skipped: a person said the bid does not belong in the Library (lost, not worth reusing, or added under another
 * name). A record, never a gate: the bid itself is untouched, and Put back or Undo lists it again.
 */

/** The day the Library was seeded from the Responsive export: bids sent before it are already in the Library. */
export const LIBRARY_SEEDED_ON = "2026-09-23";

/**
 * D-641: the team adds a sent bid's final within this many days of the send, so the drafts after it learn its words.
 * A record, never a gate (D-545): a late bid is marked late and can still be added or skipped.
 */
export const ADD_WITHIN_DAYS = 7;

/** The last day to add a bid sent on `sent_on` (YYYY-MM-DD), and its moment: the end of that day on the team's clock. */
export function addBy(sent_on: string): { day: string; due_at: string } {
  const day = new Date(Date.parse(`${sent_on.slice(0, 10)}T00:00:00Z`) + ADD_WITHIN_DAYS * DAY_MS).toISOString().slice(0, 10);
  return { day, due_at: endOfDayIn(day, teamZone()) };
}

/** How far an added proposal's date may sit from the bid's and still read as the same bid. */
const SAME_BID_DAYS = 7;

export interface SentBid {
  rfp_id: string;
  rfp_name: string;
  buyer: string;
  sent_on: string;
  /** The CRM's proposal lead, when it names one. */
  lead: string | null;
  /** An added proposal that may be this bid, filed under another spelling of the buyer. */
  maybe: { buyer: string; sent_on: string } | null;
  /** Its receipt is in Signet: what is missing is the final the team submitted. */
  signet: boolean;
  /** D-641: the last day to add it (`addBy`). */
  add_by: string;
  /** "Late 3 days" once that day has gone by, in the words Today uses for its act. */
  late: string | null;
}

const dayDiff = (a: string, b: string) => Math.abs(Date.parse(a.slice(0, 10)) - Date.parse(b.slice(0, 10))) / DAY_MS;
/** Loose on purpose, since it only says "maybe": a distinctive word of the bid's buyer is in the proposal's ("Northfield Treasurer"). */
const sameBuyer = (proposal: string, buyer: string) => issuerNamedIn(buyer, proposal) !== null;

/** The buyers Add a submitted proposal offers: every real RFP's issuer, once, A to Z. */
export function knownBuyers(db: Db): string[] {
  const names = db.selectDistinct({ name: rfp_opportunities.issuer_name }).from(rfp_opportunities).where(notPractice(rfp_opportunities.rfp_id)).all();
  return [...new Set(names.map((r) => r.name.trim()).filter(Boolean))].sort();
}

const SKIP_EVENTS = ["library.sent_bid_skipped", "library.sent_bid_put_back"] as const;

/** Each bid's skip and put-back events, oldest first, with any an Undo took back left out. */
function skipEvents(db: Pick<Db, "select">, rfp_id?: string): WorkflowEventRow[] {
  const all = db
    .select()
    .from(workflow_events)
    .where(and(inArray(workflow_events.event_type, [...SKIP_EVENTS]), eq(workflow_events.related_object_type, "rfp"), rfp_id ? eq(workflow_events.related_object_id, rfp_id) : undefined))
    .orderBy(asc(workflow_events.sequence))
    .all();
  return withoutReversed(all);
}

/** The bids whose newest skip event is a skip. */
export function skippedBids(db: Pick<Db, "select">): Set<string> {
  const latest = new Map<string, string>();
  for (const e of skipEvents(db)) if (e.related_object_id) latest.set(e.related_object_id, e.event_type);
  return new Set([...latest].filter(([, t]) => t === "library.sent_bid_skipped").map(([id]) => id));
}

export type SkipResult = { ok: true; message: string } | { ok: false; message: string };

/** Skip a sent bid, or put a skipped one back. The RFP's id rides on the event's object, so a closed bid's Undo is never refused. */
export function setBidSkipped(db: Db, principal: Pick<Principal, "actor_id" | "correlation_id" | "via">, input: { rfp_id: string; skip: boolean; note?: string | null }): SkipResult {
  const rfp = db.select({ name: rfp_opportunities.rfp_name, buyer: rfp_opportunities.issuer_name }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, input.rfp_id)).get();
  if (!rfp) return { ok: false, message: "That RFP does not exist." };
  if (skippedBids(db).has(input.rfp_id) === input.skip) return { ok: false, message: input.skip ? `“${rfp.name}” is skipped already.` : `“${rfp.name}” is not skipped.` };
  appendEvent(db, principal, {
    event_type: input.skip ? "library.sent_bid_skipped" : "library.sent_bid_put_back",
    related_object_type: "rfp",
    related_object_id: input.rfp_id,
    reason: input.note?.trim().slice(0, 300) || null,
    metadata: { rfp_name: rfp.name },
  });
  // Short, for a toast: the buyer names the bid, and the toast's Undo puts it back.
  const bid = `the ${rfp.buyer.trim() || rfp.name} bid`;
  return { ok: true, message: input.skip ? `Skipped ${bid}.` : `Put ${bid} back.` };
}

/** Skipped goes back to listed, and put back to skipped, while that event is still the bid's newest. */
const reverseSkip: Reverser = (db, e, by) => {
  const name = `“${typeof e.metadata?.rfp_name === "string" ? e.metadata.rfp_name : "That bid"}”`;
  if (!e.related_object_id || skipEvents(db, e.related_object_id).at(-1)?.event_id !== e.event_id) return { ok: false, why: `${name} has changed since, so it stays as it is now.` };
  appendEvent(db, by.principal, {
    event_type: e.event_type === "library.sent_bid_skipped" ? "library.sent_bid_put_back" : "library.sent_bid_skipped",
    related_object_type: "rfp",
    related_object_id: e.related_object_id,
    reason: by.reason ?? UNDID,
    metadata: { rfp_name: e.metadata?.rfp_name ?? null, ...reverses(e, by) },
  });
  return { ok: true };
};

export const SENT_BID_REVERSERS = {
  "library.sent_bid_skipped": reverseSkip,
  "library.sent_bid_put_back": reverseSkip,
} satisfies Record<string, Reverser>;

/** Sent bids the Library does not have, the one to add soonest first (D-641). */
export function sentBidsToAdd(db: Db, opts: { since?: string; now?: Date } = {}): SentBid[] {
  const now = opts.now ?? new Date();
  const since = opts.since ?? LIBRARY_SEEDED_ON;
  const crm = new Map(db.select({ rfp_id: zoho_rfp_records.rfp_id, at: zoho_rfp_records.submission_date, lead: zoho_rfp_records.proposal_lead }).from(zoho_rfp_records).all().map((r) => [r.rfp_id, r] as const));
  // The receipt's day, newest receipt per RFP: a bid recorded as submitted in Signet is sent whatever the CRM says.
  const receipts = new Map(liveReceipts(db, { order: "oldest" }).map((r) => [r.rfp_id, r.submitted_at] as const));
  const shipped = db.select({ rfp_id: shipped_answers.rfp_id, bid_key: shipped_answers.bid_key, buyer: shipped_answers.buyer, sent_on: shipped_answers.shipped_on }).from(shipped_answers).all();
  // A final added in Signet counts while no Undo took its add back; a proposal from a download always counts.
  const added = rfpsWithFinal(db);
  for (const s of shipped) if (s.rfp_id && !isAddedBid(s.bid_key)) added.add(s.rfp_id);
  const skipped = skippedBids(db);
  const unmatched = [...new Map(shipped.filter((s) => !s.rfp_id).map((s) => [`${s.buyer}|${s.sent_on}`, s] as const)).values()];

  const out: SentBid[] = [];
  for (const r of db
    .select({ rfp_id: rfp_opportunities.rfp_id, rfp_name: rfp_opportunities.rfp_name, buyer: rfp_opportunities.issuer_name, due: rfp_opportunities.submission_deadline })
    .from(rfp_opportunities)
    .where(and(or(eq(rfp_opportunities.submission_state, "confirmed"), inArray(rfp_opportunities.rfp_id, [...receipts.keys()])), notPractice(rfp_opportunities.rfp_id), notDuplicate(rfp_opportunities.rfp_id)))
    .all()) {
    if (added.has(r.rfp_id) || skipped.has(r.rfp_id)) continue;
    const at = receipts.get(r.rfp_id) ?? crm.get(r.rfp_id)?.at ?? r.due;
    if (!at) continue;
    const sent_on = at.slice(0, 10);
    if (sent_on < since) continue;
    const maybe = unmatched.find((s) => sameBuyer(s.buyer, r.buyer) && dayDiff(s.sent_on, sent_on) <= SAME_BID_DAYS);
    const due = addBy(sent_on);
    out.push({
      rfp_id: r.rfp_id,
      rfp_name: r.rfp_name,
      buyer: r.buyer,
      sent_on,
      lead: crm.get(r.rfp_id)?.lead?.trim() || null,
      maybe: maybe ? { buyer: maybe.buyer, sent_on: maybe.sent_on } : null,
      signet: receipts.has(r.rfp_id),
      add_by: due.day,
      late: stepLateWords(due.due_at, now),
    });
  }
  return out.sort((a, b) => a.add_by.localeCompare(b.add_by) || a.buyer.localeCompare(b.buyer));
}
