import { randomUUID } from "node:crypto";
import { and, desc, eq, inArray, isNotNull, ne, sql } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import type { Entity, LineOfBusiness } from "@/lib/domain/enums";
import { content_item_versions, content_items, outcome_records, response_items, rfp_opportunities, shipped_answers, zoho_rfp_records } from "@/lib/domain/schema";
import { isRetired } from "@/lib/domain/trust-sets";
import { states, WENT_OUT_STATES } from "@/lib/rfp/lifecycle";
import { sha256Hex } from "@/lib/text/hash";
import { plainText } from "@/lib/text/rich";
import { notPractice } from "@/lib/tour/practice-scope";
import { clientKey } from "@/lib/write/last-time";
import { sentSources } from "./sent-answers";
import { recordEvent } from "@/lib/domain/events";
import { DAY_MS } from "@/lib/time/day";

/**
 * D-152. What TSI sent, and what it says about the Library (library-intake/standard.md, KB plan
 * steps 3 and 4). Three things live here:
 *  - an entry's true-as-of date: when its words were last really written, not when they were imported;
 *  - its shipped evidence: how many bids it went out in, how many of those TSI won, and when it last went;
 *  - the import of a shipped proposal's pieces (`retrieve/import/proposals.ts`) into `shipped_answers`,
 *    each matched to the CRM's record of its bid and to the Library entry it repeats or rewords.
 * Nothing here changes an entry. A rewording is only marked; the Inbox offers it to a person.
 */

/** Nikki's team stopped editing in Responsive in July 2026. Later "updated" dates there are not edits. */
export const RESPONSIVE_FROZEN_ON = "2026-06-30";

/** When an entry's words were last really written (YYYY-MM-DD). */
export function trueAsOf(item: { created_at: string; metadata: unknown }, lastAppEdit: string | null): string {
  const m = (item.metadata ?? {}) as { responsive_updated?: unknown; created_date?: unknown };
  const fromExport = typeof m.responsive_updated === "string" && /^\d{4}-\d{2}-\d{2}/.test(m.responsive_updated) ? m.responsive_updated.slice(0, 10) : null;
  const capped = fromExport && fromExport > RESPONSIVE_FROZEN_ON ? RESPONSIVE_FROZEN_ON : fromExport;
  const dates = [capped, lastAppEdit?.slice(0, 10) ?? null].filter((d): d is string => !!d);
  return dates.length ? dates.sort().at(-1)! : item.created_at.slice(0, 10);
}

/** The latest in-app edit per entry (versions a person wrote, not ones an import wrote). */
export function lastAppEdits(db: Db, ids?: readonly string[]): Map<string, string> {
  const rows = db
    .select({ id: content_item_versions.content_item_id, at: sql<string>`max(${content_item_versions.created_at})` })
    .from(content_item_versions)
    .where(and(ne(content_item_versions.via, "import"), ids ? inArray(content_item_versions.content_item_id, [...ids]) : undefined))
    .groupBy(content_item_versions.content_item_id)
    .all();
  return new Map(rows.map((r) => [r.id, r.at]));
}

/**
 * Zoom-out step 5 (Code MUST 1). The latest in-app edit per entry, leaving out the versions the carry (D-226) wrote from
 * one RFP's answers: a bid's own receipt versions are the final's predecessor, never newer than the final. Without this,
 * a Word change to an answer the carry already took reads as "older" than the entry and is never offered.
 */
export function lastAppEditsExcept(db: Db, ids?: readonly string[]): (content_item_id: string, rfp_id: string | null) => string | null {
  const rows = db
    .select({ id: content_item_versions.content_item_id, at: content_item_versions.created_at, rfp_id: response_items.rfp_id })
    .from(content_item_versions)
    .leftJoin(response_items, eq(response_items.response_item_id, content_item_versions.related_object_id))
    .where(and(ne(content_item_versions.via, "import"), ids ? inArray(content_item_versions.content_item_id, [...ids]) : undefined))
    .all();
  const by = new Map<string, Array<{ at: string; rfp_id: string | null }>>();
  for (const r of rows) by.set(r.id, [...(by.get(r.id) ?? []), { at: r.at, rfp_id: r.rfp_id }]);
  return (content_item_id, rfp_id) =>
    (by.get(content_item_id) ?? [])
      .filter((e) => !rfp_id || e.rfp_id !== rfp_id)
      .map((e) => e.at)
      .sort()
      .at(-1) ?? null;
}

export interface ShippedEvidence {
  /** Distinct bids it went out in: shipped proposals that repeat or reword it, and RFPs in the app that cited it. */
  bids: number;
  won: number;
  /** When it last went out (YYYY-MM-DD). */
  last_shipped: string | null;
}

/** Per entry, each distinct bid it went out in: when it went, and whether TSI won it. */
export function bidsByEntry(db: Db): Map<string, Map<string, { at: string; won: boolean }>> {
  const won = new Set(
    db
      .select({ rfp_id: outcome_records.rfp_id })
      .from(outcome_records)
      .where(eq(outcome_records.final_outcome, "won"))
      .all()
      .map((r) => r.rfp_id),
  );
  // Per entry: bid -> { date, won }.
  const per = new Map<string, Map<string, { at: string; won: boolean }>>();
  const add = (item: string, bid: string, at: string, w: boolean) => {
    const bids = per.get(item) ?? new Map<string, { at: string; won: boolean }>();
    const prev = bids.get(bid);
    bids.set(bid, { at: prev && prev.at > at ? prev.at : at, won: w || !!prev?.won });
    per.set(item, bids);
  };

  for (const r of db
    .select({ item: shipped_answers.content_item_id, bid: shipped_answers.bid_key, rfp: shipped_answers.rfp_id, at: shipped_answers.shipped_on })
    .from(shipped_answers)
    .where(and(isNotNull(shipped_answers.content_item_id), inArray(shipped_answers.match, ["same", "newer", "older"])))
    .all()) {
    // A matched bid counts once, whether it came from the download or the app.
    add(r.item!, r.rfp ?? `download:${r.bid}`, r.at, !!r.rfp && won.has(r.rfp));
  }

  const sent = states(WENT_OUT_STATES);
  const bids = db
    .select({ rfp: rfp_opportunities.rfp_id, due: rfp_opportunities.submission_deadline, created: rfp_opportunities.created_at })
    .from(rfp_opportunities)
    .where(and(inArray(rfp_opportunities.lifecycle_state, sent), notPractice(rfp_opportunities.rfp_id)))
    .all();
  // D-630: the entries the sent versions cited, not the newest approved ones.
  const cited = sentSources(db, bids.map((b) => b.rfp));
  for (const b of bids) for (const item of cited.get(b.rfp) ?? []) add(item, b.rfp, (b.due ?? b.created).slice(0, 10), won.has(b.rfp));

  // An entry made from an RFP's approved answer (carry.ts, or the Inbox) went out in that bid, though no answer cites it.
  for (const r of db
    .select({ item: content_items.content_item_id, rfp: rfp_opportunities.rfp_id, due: rfp_opportunities.submission_deadline, created: rfp_opportunities.created_at })
    .from(content_items)
    .innerJoin(response_items, eq(response_items.response_item_id, content_items.origin_ref))
    .innerJoin(rfp_opportunities, eq(rfp_opportunities.rfp_id, response_items.rfp_id))
    .where(and(eq(content_items.origin, "rfp_answer"), inArray(rfp_opportunities.lifecycle_state, sent), notPractice(rfp_opportunities.rfp_id)))
    .all())
    add(r.item, r.rfp, (r.due ?? r.created).slice(0, 10), won.has(r.rfp));

  return per;
}

export function shippedEvidence(db: Db): Map<string, ShippedEvidence> {
  const out = new Map<string, ShippedEvidence>();
  for (const [item, bids] of bidsByEntry(db)) {
    const list = [...bids.values()];
    out.set(item, { bids: list.length, won: list.filter((b) => b.won).length, last_shipped: list.map((b) => b.at).sort().at(-1) ?? null });
  }
  return out;
}

/** Word five-grams: long enough that two answers sharing many of them share wording, not just topic. */
const K = 5;
const words = (text: string) => plainText(text).toLowerCase().match(/[a-z0-9]+/g) ?? [];
export function grams(text: string): Set<string> {
  const w = words(text);
  const out = new Set<string>();
  for (let i = 0; i + K <= w.length; i++) out.add(w.slice(i, i + K).join(" "));
  return out;
}

export const SAME_SHARE = 0.8;

const NUMBER_WORDS = new Set("zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty thirty forty fifty sixty seventy eighty ninety hundred thousand million billion".split(" "));
const figures = (text: string) => new Set(words(text).filter((w) => /^\d/.test(w) || NUMBER_WORDS.has(w)));

/** `of` repeats `within`: SAME_SHARE of its wording is there, and no figure `within` lacks, as written ("seven" is not "7"; that only offers an update to dismiss). */
export function repeatsWording(of: string, within: string): boolean {
  if (wordingShare(of, within) < SAME_SHARE) return false;
  const has = figures(within);
  return [...figures(of)].every((f) => has.has(f));
}

/** D-378. Share of `of`'s five-grams that `within` also has: 1 when every run of five words in `of` went out in `within`. */
export function wordingShare(of: string, within: string): number {
  return gramShare(grams(of), grams(within));
}

/** `wordingShare` on five-grams already taken, for comparing many texts with many. */
export function gramShare(a: Set<string>, b: Set<string>): number {
  if (!a.size) return 0;
  let n = 0;
  for (const g of a) if (b.has(g)) n++;
  return n / a.size;
}
/** Below this, the piece is not a rewording of the entry. */
const REWORD_SHARE = 0.3;

export interface EntryMatch {
  content_item_id: string;
  /** Share of the piece's five-grams that the entry also has. */
  share: number;
}

/** An index of the Library's wording, built once per import. */
export class WordingIndex {
  private byGram = new Map<string, string[]>();
  constructor(entries: Iterable<{ content_item_id: string; text: string }>) {
    for (const e of entries) {
      for (const g of grams(e.text)) {
        const list = this.byGram.get(g);
        if (list) list.push(e.content_item_id);
        else this.byGram.set(g, [e.content_item_id]);
      }
    }
  }
  /** The entry sharing the most of this text's wording, among those `accept` takes when given, or null. */
  best(text: string, accept?: (content_item_id: string) => boolean): EntryMatch | null {
    const g = grams(text);
    if (!g.size) return null;
    const counts = new Map<string, number>();
    for (const x of g) for (const id of this.byGram.get(x) ?? []) counts.set(id, (counts.get(id) ?? 0) + 1);
    let top: EntryMatch | null = null;
    for (const [id, n] of counts) if ((!accept || accept(id)) && (!top || n > top.share * g.size)) top = { content_item_id: id, share: n / g.size };
    return top;
  }
}

/** Words too common in RFP questions to say what one asks. */
const QUESTION_STOP = new Set(
  "a an the and or of to in on for with by at as is are be been being this that these those it its your you our we us they their them what which who whom how when where why do does did has have had will would shall should can could may might must please describe explain provide detail details include including any all each other such than then there here about into from over under also not no yes if".split(" "),
);
/** Words every RFP uses for the parties, which say nothing about what a question asks. */
const QUESTION_PARTY = new Set("tsi company bidder proposer supplier purchaser applicant respondent offeror vendor client county agency organization organisation".split(" "));
/** A question's content words, lightly stemmed so "controls" and "control" meet. */
export function questionWords(text: string): Set<string> {
  const out = new Set<string>();
  for (const w of plainText(text).toLowerCase().match(/[a-z0-9]+/g) ?? []) {
    if (w.length < 3 || QUESTION_STOP.has(w)) continue;
    const s = w.length > 4 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w;
    if (!QUESTION_PARTY.has(s)) out.add(s);
  }
  return out;
}
/**
 * Two forms of one word: "operating" and "operation", "licensed" and "licences", "train" and "training",
 * "contractor" and "subcontractor". Words that share their first six letters, a word of five or more that starts
 * the other, or one long word inside the other. Six letters, not five, keeps topics apart that RFPs ask about
 * separately: compliance and complaint, collection and college, procedure and process.
 */
export function sameWord(a: string, b: string): boolean {
  [a, b] = [a.replace(/^licenc/, "licens"), b.replace(/^licenc/, "licens")];
  if (a === b) return true;
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  if (short.length >= 6 && short.slice(0, 6) === long.slice(0, 6)) return true;
  if (short.length >= 5 && long.startsWith(short)) return true;
  return short.length >= 6 && long.includes(short);
}
/** Share of the shorter question's content words the other one has, in any form: 1 when one asks about everything the other names. */
export function questionShare(a: string, b: string): number {
  const [x, y] = [questionWords(a), questionWords(b)];
  if (!x.size || !y.size) return 0;
  const [small, big] = x.size <= y.size ? [x, y] : [y, x];
  let n = 0;
  for (const w of small) for (const v of big) if (sameWord(w, v)) { n++; break; }
  return n / small.size;
}
/**
 * D-597. At or above this, a piece's question (or, for a section, its heading) asks about what the entry's title names,
 * so a rewording of the entry's words may be its next version. Loose on purpose: this only keeps answers to other
 * questions from counting as the entry's; whether the two answers are interchangeable is the Inbox read's to say.
 * Chosen on the hand-labelled pairs from the first live dry run (`question-match.cases.ts`): at 0.15 it keeps 20 of
 * 21 true pairs and 3 of 32 false ones; at 0.34 it kept 8 of 21. The re-match dry run reports what nearby values do.
 */
export const QUESTION_MATCH = 0.15;
/** The question a piece answers: its question, else its section's heading. */
export const pieceQuestion = (p: { question: string; section: string }) => p.question.trim() || p.section.trim();
/** Whether a piece and an entry answer the same question. */
export const sameQuestion = (entryTitle: string, question: string) => questionShare(entryTitle, question) >= QUESTION_MATCH;

/**
 * How a piece stands against the Library: the entry's words, a rewording sent after or before them, or new.
 * D-597: a rewording counts only when the piece answers the entry's question; shared boilerplate under another
 * question is a new answer, so it is never offered as the entry's next version nor counted as sent with it.
 */
export function matchKind(share: number, shippedOn: string, entryAsOf: string, sameQ: boolean, newFigure = false): "same" | "newer" | "older" | "new" {
  if (share >= SAME_SHARE && !newFigure) return "same";
  if (share >= SAME_SHARE || (share >= REWORD_SHARE && sameQ)) return shippedOn > entryAsOf ? "newer" : "older";
  return "new";
}

/** How far a bid's date may sit from the CRM record's submission date and still be that bid. */
const BID_DATE_WINDOW_DAYS = 120;
const days = (a: string, b: string) => Math.abs(Date.parse(a.slice(0, 10)) - Date.parse(b.slice(0, 10))) / DAY_MS;

/** The CRM's record of a shipped bid: same buyer, the closest submission date within the window. */
export function matchBid(db: Db, buyer: string, shippedOn: string): string | null {
  const key = clientKey(buyer);
  if (!key) return null;
  const crmDates = new Map(
    db
      .select({ rfp_id: zoho_rfp_records.rfp_id, at: zoho_rfp_records.submission_date })
      .from(zoho_rfp_records)
      .all()
      .filter((r) => r.at)
      .map((r) => [r.rfp_id, r.at!] as const),
  );
  const rows = db
    .select({ rfp_id: rfp_opportunities.rfp_id, issuer: rfp_opportunities.issuer_name, due: rfp_opportunities.submission_deadline })
    .from(rfp_opportunities)
    .where(notPractice(rfp_opportunities.rfp_id))
    .all()
    .filter((r) => {
      const k = clientKey(r.issuer);
      return k === key || (k.length > 4 && key.length > 4 && (k.includes(key) || key.includes(k)));
    })
    .map((r) => ({ id: r.rfp_id, at: crmDates.get(r.rfp_id) ?? r.due }))
    .filter((r): r is { id: string; at: string } => !!r.at && days(r.at, shippedOn) <= BID_DATE_WINDOW_DAYS)
    .sort((a, b) => days(a.at, shippedOn) - days(b.at, shippedOn));
  return rows[0]?.id ?? null;
}

export interface ShippedPiece {
  bid_key: string;
  /** The RFP this bid is, when the person added its final from the RFP: then matchBid does not guess. */
  rfp_id?: string | null;
  buyer: string;
  entity: Entity | null;
  line_of_business: LineOfBusiness | null;
  shipped_on: string;
  kind: "question" | "section";
  question: string;
  section: string;
  answer: string;
  file: string;
  ordinal: number;
}

export interface ShippedImportReport {
  pieces: number;
  added: number;
  updated: number;
  bids: number;
  bids_matched: number;
  by_match: Record<"same" | "newer" | "older" | "new", number>;
  /** Library entries with a newer rewording, the strongest next-version candidates. */
  entries_with_newer: number;
}

/**
 * Writes shipped pieces to `shipped_answers`, matched to their bid and to the Library. Safe to rerun:
 * a piece is keyed by its bid, kind, question and answer, so a rerun refreshes the matches in place.
 */
export function importShipped(
  db: Db,
  pieces: readonly ShippedPiece[],
  by: { actor_type: "system" | "user"; actor_id: string; metadata?: Record<string, unknown> } = { actor_type: "system", actor_id: "retrieve.importShipped" },
): ShippedImportReport {
  const entries = db
    .select({ content_item_id: content_items.content_item_id, title: content_items.title, body: content_items.content_text_or_reference, type: content_items.content_type, trust: content_items.trust_status, created_at: content_items.created_at, metadata: content_items.metadata })
    .from(content_items)
    .all()
    .filter((e) => e.type !== "source_document" && e.type !== "attachment" && !isRetired(e.trust));
  const edits = lastAppEditsExcept(db);
  const byId = new Map(entries.map((e) => [e.content_item_id, e]));
  // The entry's as-of for a piece of this bid: versions the carry wrote from the same bid do not count (lastAppEditsExcept).
  const asOf = (id: string, rfp_id: string | null) => trueAsOf(byId.get(id)!, edits(id, rfp_id));
  const titles = new Map(entries.map((e) => [e.content_item_id, e.title]));
  const bodies = new Map(entries.map((e) => [e.content_item_id, e.body]));
  const index = new WordingIndex(entries.map((e) => ({ content_item_id: e.content_item_id, text: e.body })));

  const bidRfp = new Map<string, string | null>();
  const report: ShippedImportReport = { pieces: pieces.length, added: 0, updated: 0, bids: 0, bids_matched: 0, by_match: { same: 0, newer: 0, older: 0, new: 0 }, entries_with_newer: 0 };
  const newer = new Set<string>();

  db.transaction((tx) => {
    for (const p of pieces) {
      // Zoom-out step 5: a final added from its RFP names the bid; otherwise the buyer and the date find it.
      if (!bidRfp.has(p.bid_key)) bidRfp.set(p.bid_key, p.rfp_id ?? matchBid(db, p.buyer, p.shipped_on));
      // A verbatim copy is its entry's whatever the question; otherwise the closest wording among entries that answer the same question.
      const q = pieceQuestion(p);
      const asks = (id: string) => sameQuestion(titles.get(id) ?? "", q);
      const top = index.best(p.answer);
      const best = top && top.share < SAME_SHARE && !asks(top.content_item_id) ? (index.best(p.answer, asks) ?? top) : top;
      const newFigure = !!best && best.share >= SAME_SHARE && !repeatsWording(p.answer, bodies.get(best.content_item_id) ?? "");
      const kind = best ? matchKind(best.share, p.shipped_on, asOf(best.content_item_id, bidRfp.get(p.bid_key) ?? null), asks(best.content_item_id), newFigure) : "new";
      if (kind === "newer" && best) newer.add(best.content_item_id);
      report.by_match[kind]++;
      const piece_hash = sha256Hex(`${p.question}\n${p.answer}`);
      const values = {
        rfp_id: bidRfp.get(p.bid_key) ?? null,
        bid_key: p.bid_key,
        buyer: p.buyer,
        entity: p.entity,
        line_of_business: p.line_of_business,
        shipped_on: p.shipped_on,
        kind: p.kind,
        question: p.question,
        section: p.section,
        answer_text: p.answer,
        piece_hash,
        source_file: p.file,
        ordinal: p.ordinal,
        content_item_id: kind === "new" ? null : best!.content_item_id,
        match: kind,
        match_score: best ? Math.round(best.share * 1000) / 1000 : null,
      };
      const existing = tx
        .select({ id: shipped_answers.shipped_answer_id })
        .from(shipped_answers)
        .where(and(eq(shipped_answers.bid_key, p.bid_key), eq(shipped_answers.kind, p.kind), eq(shipped_answers.piece_hash, piece_hash)))
        .get();
      if (existing) {
        tx.update(shipped_answers).set(values).where(eq(shipped_answers.shipped_answer_id, existing.id)).run();
        report.updated++;
      } else {
        tx.insert(shipped_answers).values(values).run();
        report.added++;
      }
    }
    report.bids = bidRfp.size;
    report.bids_matched = [...bidRfp.values()].filter(Boolean).length;
    report.entries_with_newer = newer.size;
    recordEvent(tx, { correlation_id: randomUUID(), event_type: "content.shipped_imported", actor_type: by.actor_type, actor_id: by.actor_id, metadata: { ...report, ...by.metadata } });
  });
  return report;
}

/** Every piece TSI sent one buyer, newest first: the "everything we told Denver Health" read. */
export function shippedToBuyer(db: Db, buyer: string) {
  const key = clientKey(buyer);
  return db
    .select()
    .from(shipped_answers)
    .orderBy(desc(shipped_answers.shipped_on), shipped_answers.ordinal)
    .all()
    .filter((r) => clientKey(r.buyer) === key);
}
