import { and, eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { rfp_opportunities, shipped_answers, zoho_rfp_records } from "@/lib/domain/schema";
import { liveReceipts } from "@/lib/export/receipts";
import { notDuplicate } from "@/lib/rfp/duplicates";
import { notPractice } from "@/lib/tour/practice-scope";
import { issuerNamedIn } from "./inbox";
import { DAY_MS } from "@/lib/time/day";

/**
 * D-566 PR B. The bids TSI sent since the Library was seeded that the Library does not have yet, so From RFPs can say
 * how many to add and which. Read-only.
 *
 * Sent: the RFP's submission is confirmed (the CRM's Submitted, Won or Lost, or the bid submitted in Signet), on the
 * CRM's submission date, else its due date, on or after `LIBRARY_SEEDED_ON`.
 * In the Library: a sent proposal was added for that RFP, or its receipt is recorded (its answers wait in From RFPs).
 * Maybe added: a sent proposal for the same buyer within a week of the date that matched no RFP (the buyer typed
 * another way); it is listed apart, with the proposal's buyer and date, rather than as missing.
 */

/** The day the Library was seeded from the Responsive export: bids sent before it are already in the Library. */
export const LIBRARY_SEEDED_ON = "2026-09-23";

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
}

const dayDiff = (a: string, b: string) => Math.abs(Date.parse(a.slice(0, 10)) - Date.parse(b.slice(0, 10))) / DAY_MS;
/** Loose on purpose, since it only says "maybe": a distinctive word of the bid's buyer is in the proposal's ("Northfield Treasurer"). */
const sameBuyer = (proposal: string, buyer: string) => issuerNamedIn(buyer, proposal) !== null;

/** The buyers Add a submitted proposal offers: every real RFP's issuer, once, A to Z. */
export function knownBuyers(db: Db): string[] {
  const names = db.selectDistinct({ name: rfp_opportunities.issuer_name }).from(rfp_opportunities).where(notPractice(rfp_opportunities.rfp_id)).all();
  return [...new Set(names.map((r) => r.name.trim()).filter(Boolean))].sort();
}

/** Sent bids the Library does not have, newest first. */
export function sentBidsToAdd(db: Db, opts: { since?: string } = {}): SentBid[] {
  const since = opts.since ?? LIBRARY_SEEDED_ON;
  const crm = new Map(db.select({ rfp_id: zoho_rfp_records.rfp_id, at: zoho_rfp_records.submission_date, lead: zoho_rfp_records.proposal_lead }).from(zoho_rfp_records).all().map((r) => [r.rfp_id, r] as const));
  const receipts = new Set(liveReceipts(db).map((r) => r.rfp_id));
  const shipped = db.select({ rfp_id: shipped_answers.rfp_id, buyer: shipped_answers.buyer, sent_on: shipped_answers.shipped_on }).from(shipped_answers).all();
  const added = new Set(shipped.map((s) => s.rfp_id).filter(Boolean));
  const unmatched = [...new Map(shipped.filter((s) => !s.rfp_id).map((s) => [`${s.buyer}|${s.sent_on}`, s] as const)).values()];

  const out: SentBid[] = [];
  for (const r of db
    .select({ rfp_id: rfp_opportunities.rfp_id, rfp_name: rfp_opportunities.rfp_name, buyer: rfp_opportunities.issuer_name, due: rfp_opportunities.submission_deadline })
    .from(rfp_opportunities)
    .where(and(eq(rfp_opportunities.submission_state, "confirmed"), notPractice(rfp_opportunities.rfp_id), notDuplicate(rfp_opportunities.rfp_id)))
    .all()) {
    if (added.has(r.rfp_id) || receipts.has(r.rfp_id)) continue;
    const at = crm.get(r.rfp_id)?.at ?? r.due;
    if (!at) continue;
    const sent_on = at.slice(0, 10);
    if (sent_on < since) continue;
    const maybe = unmatched.find((s) => sameBuyer(s.buyer, r.buyer) && dayDiff(s.sent_on, sent_on) <= SAME_BID_DAYS);
    out.push({ rfp_id: r.rfp_id, rfp_name: r.rfp_name, buyer: r.buyer, sent_on, lead: crm.get(r.rfp_id)?.lead?.trim() || null, maybe: maybe ? { buyer: maybe.buyer, sent_on: maybe.sent_on } : null });
  }
  return out.sort((a, b) => b.sent_on.localeCompare(a.sent_on) || a.buyer.localeCompare(b.buyer));
}
