import { instantMs } from "@/lib/time/zone";
import { and, desc, eq, inArray } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { isLive } from "@/lib/rfp/lifecycle";
import { closeRfp } from "@/lib/rfp/close";
import { recordEvent } from "@/lib/domain/events";
import { DAY_MS } from "@/lib/time/day";

/**
 * D-148. An RFP someone started in the app (from Intake, or Add RFP) and the record someone typed
 * into the CRM for the same bid rarely share a name or a solicitation number, so the import used
 * to add the CRM's record as a second RFP. Now a CRM record that looks like an RFP already here
 * waits for a person: one Today act asks "same RFP?". Yes links them (and closes a copy an
 * earlier sync added, the D-144 way); No lets the record in as its own RFP. The answer is kept,
 * so nobody is asked twice. Nothing here calls a model or the CRM.
 */

/**
 * Words that say nothing about which bid it is. TSI's own line of work is in here too: nearly
 * every bid it sees is for "tertiary debt collection services", so those words can't tell two
 * apart (the first live run matched one collections RFP to four universities' records).
 */
const FILLER = new Set(
  (
    "the and for of to a an in on with by services service rfp rfq rfi rfx ifb itb request proposal proposals bid solicitation n a na " +
    "debt debts collection collections recovery receivable receivables accounts account agency agencies primary secondary tertiary outsourcing outsourced management " +
    "program programs contract contracts support solutions"
  ).split(" "),
);

const words = (s: string | null | undefined) =>
  new Set(
    (s ?? "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .split(" ")
      .filter((w) => w.length >= 4 && !FILLER.has(w)),
  );

/** Share of the smaller name's words the other name has too. */
function nameOverlap(a: string, b: string): number {
  const wa = words(a);
  const wb = words(b);
  const small = wa.size <= wb.size ? wa : wb;
  const big = small === wa ? wb : wa;
  if (!small.size) return 0;
  let n = 0;
  for (const w of small) if (big.has(w)) n++;
  return n / small.size;
}

export interface MatchSide {
  rfp_name: string;
  issuer_name: string | null;
  submission_deadline: string | null;
  /** The RFP's own clock, for a deadline stored with no zone; TSI's when absent. */
  submission_timezone?: string | null;
}

/** Words too common in buyer names to tie two records together. */
const GENERIC_BUYER = new Set(
  "the and for of city county state department dept government services service health community college university district authority office commission agency board public national inc llc corp corporation company group division purchasing shared administration facilities".split(" "),
);

/** State codes a buyer name may use for the state ("WV Department of Health"). */
const STATES: Record<string, string> = {
  al: "alabama", ak: "alaska", az: "arizona", ar: "arkansas", ca: "california", co: "colorado", ct: "connecticut", de: "delaware", dc: "district columbia",
  fl: "florida", ga: "georgia", hi: "hawaii", id: "idaho", il: "illinois", in: "indiana", ia: "iowa", ks: "kansas", ky: "kentucky", la: "louisiana",
  me: "maine", md: "maryland", ma: "massachusetts", mi: "michigan", mn: "minnesota", ms: "mississippi", mo: "missouri", mt: "montana", ne: "nebraska",
  nv: "nevada", nh: "hampshire", nj: "jersey", nm: "mexico", ny: "york", nc: "north carolina", nd: "north dakota", oh: "ohio", ok: "oklahoma",
  or: "oregon", pa: "pennsylvania", ri: "rhode island", sc: "south carolina", sd: "south dakota", tn: "tennessee", tx: "texas", ut: "utah",
  vt: "vermont", va: "virginia", wa: "washington", wv: "west virginia", wi: "wisconsin", wy: "wyoming",
};

/** A buyer name's words, with a two-letter state code spelled out. Only codes written in capitals count, so "in" and "or" stay words. */
function buyerWords(s: string | null): string[] {
  return (s ?? "")
    .replace(/\b([A-Z]{2})\b/g, (code) => STATES[code.toLowerCase()] ?? code)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .split(" ")
    .filter((w) => w.length >= 4);
}

/** Distinctive words two buyer names share ("west", "virginia"). */
function buyerWordsShared(a: string | null, b: string | null): number {
  const ws = (s: string | null) => new Set(buyerWords(s).filter((w) => !GENERIC_BUYER.has(w)));
  const wa = ws(a);
  let n = 0;
  for (const w of ws(b)) if (wa.has(w)) n++;
  return n;
}

/** Share of the shorter buyer name's words, common ones included, that the other has ("Department of Health Facilities"). */
function buyerOverlap(a: string | null, b: string | null): number {
  const wa = new Set(buyerWords(a));
  const wb = new Set(buyerWords(b));
  const small = wa.size <= wb.size ? wa : wb;
  const big = small === wa ? wb : wa;
  if (small.size < 2) return 0;
  let n = 0;
  for (const w of small) if (big.has(w)) n++;
  return n / small.size;
}

/**
 * Two records look like the same bid: the same buyer, and either due within two weeks of each
 * other or named alike. One shared buyer word isn't enough on its own: "Virginia" names two
 * states, so a single shared word also needs the names to agree.
 */
export function looksLikeSameBid(a: MatchSide, b: MatchSide): boolean {
  return sameBidScore(a, b) > 0;
}

/**
 * How alike two records are, 0 when they don't look like the same bid. Used to ask about the
 * likeliest CRM record first when several look like one RFP.
 */
export function sameBidScore(a: MatchSide, b: MatchSide): number {
  const shared = buyerWordsShared(a.issuer_name, b.issuer_name);
  const overlap = nameOverlap(a.rfp_name, b.rfp_name);
  const named = overlap >= 0.3;
  const ta = instantMs(a.submission_deadline, a.submission_timezone);
  const tb = instantMs(b.submission_deadline, b.submission_timezone);
  const close = Number.isFinite(ta) && Number.isFinite(tb) && Math.abs(ta - tb) <= 14 * DAY_MS;
  // A buyer named only in common words ("Department of Health Facilities") still counts when
  // nearly all of it matches, but then both the name and the date have to agree.
  const same = shared === 0 ? buyerOverlap(a.issuer_name, b.issuer_name) >= 0.75 && named && close : shared === 1 ? named : named || close;
  return same ? shared + overlap * 2 + (close ? 1 : 0) + 0.01 : 0;
}

export interface MatchDecision {
  rfp_id: string;
  same: boolean;
}

/** What people said, newest per CRM record. */
export function matchDecisions(db: Db): Map<string, MatchDecision> {
  const out = new Map<string, MatchDecision>();
  for (const e of db
    .select({ metadata: workflow_events.metadata, rfp_id: workflow_events.rfp_id })
    .from(workflow_events)
    .where(eq(workflow_events.event_type, "crm.match_decided"))
    .orderBy(workflow_events.sequence)
    .all()) {
    const m = (e.metadata ?? {}) as { zoho_record_id?: string; same?: boolean };
    if (m.zoho_record_id && e.rfp_id) out.set(m.zoho_record_id, { rfp_id: e.rfp_id, same: Boolean(m.same) });
  }
  return out;
}

export interface MatchSuggestion {
  zoho_record_id: string;
  rfp_id: string;
  rfp_name: string;
  crm_name: string;
  crm_issuer: string | null;
  crm_due: string | null;
  crm_number: string | null;
  /** The RFP an earlier sync already added for the record, when there is one. */
  copy_rfp_id: string | null;
  suggested_at: string;
}

/** Suggestions the sync recorded, by "record|rfp", so each pair is asked about once. */
export function suggestedPairs(db: Db): Set<string> {
  return new Set(
    db
      .select({ metadata: workflow_events.metadata, rfp_id: workflow_events.rfp_id })
      .from(workflow_events)
      .where(eq(workflow_events.event_type, "crm.match_suggested"))
      .all()
      .map((e) => `${(e.metadata as { zoho_record_id?: string } | null)?.zoho_record_id}|${e.rfp_id}`),
  );
}

/** "Same RFP?" questions waiting on a person: suggested, not answered, and both sides still open. */
export function openMatchSuggestions(db: Db): MatchSuggestion[] {
  const decided = matchDecisions(db);
  const latest = new Map<string, MatchSuggestion>();
  for (const e of db
    .select({ metadata: workflow_events.metadata, rfp_id: workflow_events.rfp_id, event_at: workflow_events.event_at })
    .from(workflow_events)
    .where(eq(workflow_events.event_type, "crm.match_suggested"))
    .orderBy(desc(workflow_events.sequence))
    .all()) {
    const m = (e.metadata ?? {}) as Partial<MatchSuggestion>;
    if (!m.zoho_record_id || !e.rfp_id || latest.has(m.zoho_record_id) || decided.has(m.zoho_record_id)) continue;
    latest.set(m.zoho_record_id, {
      zoho_record_id: m.zoho_record_id,
      rfp_id: e.rfp_id,
      rfp_name: "",
      crm_name: m.crm_name ?? "(no name)",
      crm_issuer: m.crm_issuer ?? null,
      crm_due: m.crm_due ?? null,
      crm_number: m.crm_number ?? null,
      copy_rfp_id: m.copy_rfp_id ?? null,
      suggested_at: e.event_at,
    });
  }
  if (!latest.size) return [];
  const rfps = new Map(
    db
      .select({
        rfp_id: rfp_opportunities.rfp_id,
        rfp_name: rfp_opportunities.rfp_name,
        issuer_name: rfp_opportunities.issuer_name,
        submission_deadline: rfp_opportunities.submission_deadline,
        state: rfp_opportunities.lifecycle_state,
        zoho: rfp_opportunities.zoho_rfp_record_id,
      })
      .from(rfp_opportunities)
      .where(inArray(rfp_opportunities.rfp_id, [...latest.values()].map((s) => s.rfp_id)))
      .all()
      .map((r) => [r.rfp_id, r] as const),
  );
  // One question per RFP: the likeliest record first. Answering "different" brings up the next.
  const best = new Map<string, { s: MatchSuggestion; score: number }>();
  for (const s of latest.values()) {
    const rfp = rfps.get(s.rfp_id);
    // Linked another way meanwhile (a hand close as duplicate, D-144), or no longer live: nothing to ask.
    if (!rfp || !isLive(rfp.state) || rfp.zoho) continue;
    // Asked under an earlier, looser rule and no longer alike: not asked.
    const score = sameBidScore(rfp, { rfp_name: s.crm_name, issuer_name: s.crm_issuer, submission_deadline: s.crm_due });
    if (!score) continue;
    const had = best.get(rfp.rfp_id);
    if (!had || score > had.score) best.set(rfp.rfp_id, { s: { ...s, rfp_name: rfp.rfp_name }, score });
  }
  return [...best.values()].map((b) => b.s);
}

/** The copy an earlier sync added for this record, while it still holds the record. */
export function copyHolding(db: Db, zoho_record_id: string) {
  return db.select().from(rfp_opportunities).where(and(eq(rfp_opportunities.zoho_rfp_record_id, zoho_record_id))).get() ?? null;
}

export type MatchResult = { ok: true; message: string } | { ok: false; message: string };

/**
 * A person answers "same RFP?". Yes: a copy an earlier sync added closes as a duplicate of this
 * RFP and hands it the CRM link (D-144); with no copy yet, the next sync ties the record here.
 * No: the record comes in as its own RFP on the next sync. Either way nobody is asked again.
 */
export function decideMatch(db: Db, input: { zoho_record_id: string; rfp_id: string; same: boolean; actor_id: string }): MatchResult {
  if (!input.actor_id.trim()) return { ok: false, message: "A person has to answer this." };
  const open = openMatchSuggestions(db).find((s) => s.zoho_record_id === input.zoho_record_id && s.rfp_id === input.rfp_id);
  if (!open) return { ok: false, message: "That question was already answered, or one of the two RFPs has closed. Reload to see where it stands." };
  const copy = input.same ? copyHolding(db, input.zoho_record_id) : null;
  if (copy && copy.rfp_id !== input.rfp_id) {
    const closed = closeRfp(db, { rfp_id: copy.rfp_id, reason: "duplicate", note: "", actor_id: input.actor_id, keep_rfp_id: input.rfp_id });
    if (!closed.ok) return closed;
  }
  recordEvent(db, {
    correlation_id: input.rfp_id,
    rfp_id: input.rfp_id,
    event_type: "crm.match_decided",
    actor_type: "user",
    actor_id: input.actor_id,
    reason: input.same ? `Same RFP as the CRM record "${open.crm_name}"` : `Not the same RFP as the CRM record "${open.crm_name}"`,
    metadata: { zoho_record_id: input.zoho_record_id, same: input.same, copy_rfp_id: copy?.rfp_id ?? null },
  });
  if (!input.same) return { ok: true, message: "Kept apart. The next CRM sync adds that record as its own RFP." };
  return {
    ok: true,
    message: copy ? `Tied together. The copy the CRM sync added is closed as a duplicate.` : "Tied together. The next CRM sync links the record to this RFP.",
  };
}
