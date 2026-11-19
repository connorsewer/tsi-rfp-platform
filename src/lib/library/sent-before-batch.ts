import { and, desc, eq, inArray, like, sql } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { content_items, outcome_records, rfp_opportunities, shipped_answers, workflow_events } from "@/lib/domain/schema";
import { policy } from "@/config/policy";
import { DAY_MS } from "@/lib/time/day";
import { undoId } from "./bulk";
import { NONE } from "./facets";
import { sentBefore, type SentBefore } from "./sent-before";

/**
 * D-378 PR 2. One owner's batch of Sent before entries for a person to confirm at once, with the bids
 * that sent each one. Use proves TSI sent the words, not that they are still true (Connor, Nov 4), so an
 * entry that states a number, names a certification or a license, or sets a contract term is listed apart
 * as "Read these first". It is shown, never taken out: a person may still confirm it. Nothing here
 * approves; the batch is confirmed through the bulk trust decision, under the person's name, with Undo.
 * Nothing waits on it either (D-545): drafting already uses Sent before entries.
 */

export interface SentBeforeBid {
  /** The buyer's short name, or the RFP's name. */
  name: string;
  /** When it went (YYYY-MM-DD). */
  at: string;
  won: boolean;
}

export interface SentBeforeBatchItem {
  id: string;
  title: string;
  used: number | null;
  owner: string | null;
  bids: SentBeforeBid[];
  /** Why a person should read it before confirming; null when the batch can carry it. */
  read_first: string | null;
}

export interface SentBeforeBatch {
  /** The owner asked for; null is the entries with no owner; undefined is everyone's. */
  owner: string | null | undefined;
  ready: SentBeforeBatchItem[];
  read_first: SentBeforeBatchItem[];
  /** Sent before entries per owner id ("none" for no owner), for the owner select. */
  per_owner: Map<string, number>;
  /** The most one batch may confirm: the bulk approval limit. */
  max: number;
}

/** The checks behind "Read these first", in the order a reason is named. Plain words, one per line in the sheet. */
const READ_FIRST: Array<[(text: string) => boolean, string]> = [
  [(t) => /\b(?:SOC\s?[12]|SSAE|ISO\s?\d{4,5}|HITRUST|PCI(?:\s?DSS)?|FISMA|FedRAMP|NIST|HIPAA|certifi(?:ed(?!\s+mail)|cation))/i.test(t), "Names a certification"],
  [(t) => /\blicen[cs](?:e|ed|es|ing)\b|\bNMLS\b|\bbond(?:ed|s)?\b/i.test(t), "States licenses or bonds"],
  [
    (t) =>
      /\bindemnif|\blimitation of liability|\bliability insurance|\binsurance\b.{0,40}\$|\bwarrant(?:y|ies)\b|\btermination\b|\bpenalt(?:y|ies)\b|\bservice levels?\b|\bSLAs?\b|\buptime\b|\bliquidated damages/i.test(t),
    "Sets a contract term",
  ],
  [statesNumber, "States a number"],
];

/** Number words before a unit: "ten business days", "thirty seconds", "twenty-five years". */
const NUMBER_WORDS =
  /\b(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand)(?:[\s-][a-z]+)?\s+(?:(?:business|calendar|working)\s+)?(?:days?|hours?|minutes?|seconds?|weeks?|months?|years?|percent)\b/i;
/** Words that mark a four-digit number as a year: "in 1970", "since 2004", "March 2025", "FY 2024". */
const YEAR_BEFORE = /\b(?:in|since|from|until|through|by|of|year|founded|established|fy|jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?,?\s*$/i;

function statesNumber(text: string): boolean {
  if (/\$\s?\d|\b\d+(?:\.\d+)?\s?(?:%|percent\b)|\b\d{1,3}(?:,\d{3})+\b/i.test(text) || NUMBER_WORDS.test(text)) return true;
  for (const m of text.matchAll(/\b\d{2,}\b/g)) {
    // A year is not a figure to check, but only when the words around it say it is a year; "2000 accounts" is a figure.
    const year = /^(?:19|20)\d{2}$/.test(m[0]) && YEAR_BEFORE.test(text.slice(Math.max(0, m.index - 24), m.index));
    if (!year) return true;
  }
  return false;
}

/** Why an answer should be read before a batch confirms it, or null. Reading too many is safe: each one can still be confirmed. */
export function readFirstReason(text: string): string | null {
  for (const [test, why] of READ_FIRST) if (test(text)) return why;
  return null;
}

/** Names and outcomes for the bids that Sent before counted. */
function bidNames(db: Db, proven: ReadonlyMap<string, SentBefore>): Map<string, { name: string; won: boolean }> {
  const keys = new Set([...proven.values()].flatMap((p) => p.went.map((w) => w.bid)));
  const rfps = [...keys].filter((k) => !k.startsWith("download:"));
  const downloads = [...keys].filter((k) => k.startsWith("download:")).map((k) => k.slice("download:".length));
  const out = new Map<string, { name: string; won: boolean }>();
  if (rfps.length) {
    const won = new Set(
      db.select({ rfp: outcome_records.rfp_id }).from(outcome_records).where(and(inArray(outcome_records.rfp_id, rfps), eq(outcome_records.final_outcome, "won"))).all().map((r) => r.rfp),
    );
    for (const r of db.select({ id: rfp_opportunities.rfp_id, short: rfp_opportunities.client_short_name, issuer: rfp_opportunities.issuer_name, name: rfp_opportunities.rfp_name }).from(rfp_opportunities).where(inArray(rfp_opportunities.rfp_id, rfps)).all())
      out.set(r.id, { name: r.short?.trim() || r.issuer.trim() || r.name, won: won.has(r.id) });
  }
  if (downloads.length) {
    for (const r of db.selectDistinct({ key: shipped_answers.bid_key, buyer: shipped_answers.buyer }).from(shipped_answers).where(inArray(shipped_answers.bid_key, downloads)).all())
      if (!out.has(`download:${r.key}`)) out.set(`download:${r.key}`, { name: r.buyer.trim() || r.key.split("/").at(-1)!, won: false });
  }
  return out;
}

/**
 * The batch for one owner (`owner` an id, null for no owner, undefined for everyone). Ready entries come
 * most bids first, then most used; the read-first list follows the same order.
 */
export function sentBeforeBatch(db: Db, opts: { owner?: string | null;  now?: Date; proven?: ReadonlyMap<string, SentBefore> } = {}): SentBeforeBatch {
  const proven = opts.proven ?? sentBefore(db, { now: opts.now });
  const max = policy.library.bulk_approve_max.value;
  const per_owner = new Map<string, number>();
  if (!proven.size) return { owner: opts.owner, ready: [], read_first: [], per_owner, max };
  const rows = db
    .select({ id: content_items.content_item_id, title: content_items.title, body: content_items.content_text_or_reference, owner: content_items.owner_id, used: content_items.usage_count })
    .from(content_items)
    .where(inArray(content_items.content_item_id, [...proven.keys()]))
    .all();
  for (const r of rows) per_owner.set(r.owner ?? NONE, (per_owner.get(r.owner ?? NONE) ?? 0) + 1);
  // `owner` null or "none" is the entries nobody owns.
  const want = opts.owner === NONE ? null : opts.owner;
  const mine = want === undefined ? rows : rows.filter((r) => (r.owner ?? null) === want);
  const names = bidNames(db, proven);
  const items: SentBeforeBatchItem[] = mine
    .map((r) => {
      const p = proven.get(r.id)!;
      return {
        id: r.id,
        title: r.title,
        used: r.used ?? null,
        owner: r.owner ?? null,
        bids: p.went.map((w) => ({ at: w.at, ...(names.get(w.bid) ?? { name: w.bid.replace(/^download:/, "").split("/").at(-1)!, won: false }) })),
        read_first: readFirstReason(`${r.title}\n${r.body}`),
      };
    })
    .sort((a, b) => b.bids.length - a.bids.length || (b.used ?? 0) - (a.used ?? 0) || a.title.localeCompare(b.title));
  return { owner: opts.owner, ready: items.filter((i) => !i.read_first), read_first: items.filter((i) => i.read_first), per_owner, max };
}

/**
 * The note stored with each approval the batch records: the evidence, in words. `lastSentBeforeBatch` finds a batch by
 * it, so if it is ever reworded, keep the old sentence in that match too.
 */
export const SENT_BEFORE_NOTE = "Confirmed from Sent before: TSI sent these words in 2 or more bids in the last 12 months.";


/** How long the To review band offers Undo on the latest confirmed batch, in days. Library › Activity keeps it after. */
const UNDO_DAYS = 14;

export interface LastSentBeforeBatch {
  batch_id: string;
  actor_id: string;
  entries: number;
  at: string;
}

/** The latest Sent before batch someone confirmed, while it can still be undone from the To review band; null when none or undone. */
export function lastSentBeforeBatch(db: Db, now = new Date()): LastSentBeforeBatch | null {
  const since = new Date(now.getTime() - UNDO_DAYS * DAY_MS).toISOString();
  const last = db
    .select({ batch_id: workflow_events.correlation_id, actor_id: workflow_events.actor_id, entries: sql<number>`count(*)`, at: sql<string>`max(${workflow_events.event_at})` })
    .from(workflow_events)
    .where(and(eq(workflow_events.event_type, "content.trust_status_changed"), eq(workflow_events.reason, SENT_BEFORE_NOTE), like(workflow_events.correlation_id, "bulk-%"), sql`${workflow_events.event_at} >= ${since}`))
    .groupBy(workflow_events.correlation_id, workflow_events.actor_id)
    .orderBy(desc(sql`max(${workflow_events.sequence})`))
    .get();
  if (!last?.batch_id) return null;
  const undone = db.select({ s: workflow_events.sequence }).from(workflow_events).where(eq(workflow_events.correlation_id, undoId(last.batch_id))).get();
  return undone ? null : { batch_id: last.batch_id, actor_id: last.actor_id, entries: Number(last.entries), at: last.at };
}
