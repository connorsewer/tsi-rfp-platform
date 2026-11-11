import { and, asc, desc, eq, inArray, lte, ne } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import type { RfpLifecycleState } from "@/lib/domain/enums";
import {
  answer_outcome_marks,
  debriefs,
  outcome_records,
  requirements,
  response_items,
  rfp_opportunities,
  submission_receipts,
  workflow_events,
} from "@/lib/domain/schema";
import { writeVersion } from "@/lib/domain/latest-version";
import { draftingRefusal, turnDrafted } from "@/lib/draft/draft";
import { turnPerson } from "@/lib/domain/charge";
import { recordEvent } from "@/lib/export/paths";
import { QUESTION_STOP_WORDS } from "@/lib/text/stop-words";
import { states, WENT_OUT_STATES } from "@/lib/rfp/lifecycle";
import { notPractice } from "@/lib/tour/practice-scope";
import { duplicateIds } from "@/lib/rfp/duplicates";
import { heldByList } from "@/lib/extract/list-gate";
import { refusal as refusal_ } from "@/lib/actions/refusals";
import { withoutFigures } from "@/lib/exhibits/figures";
import { APPROVED_STATUSES, isApprovedStatus } from "@/lib/review/approved";

/**
 * D-025. Start from last time. Public-sector clients rebid on a cycle. When TSI has submitted
 * to the same client before, the RFP header says when and how it went, and the questions that
 * match the last submission can start from what was sent. A reused answer is an ordinary
 * draft: it still goes through checks and an owner's approval. What's left to draft is new.
 * D-224: a bid the client cancelled before it went out counts too when it came later, through its approved answers.
 */

const SENT: RfpLifecycleState[] = states(WENT_OUT_STATES);
const REUSED_ACTION = "reused_from_last_bid";

const ORG_NOISE = new Set(["the", "of", "and", "for", "inc", "llc", "ltd", "corp", "corporation", "company", "co", "dept", "department"]);

/** "The City of Springfield, Inc." and "City of Springfield" are one client. */
export function clientKey(issuer: string): string {
  return issuer
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((w) => w && !ORG_NOISE.has(w))
    .join(" ");
}

export interface LastBid {
  rfp_id: string;
  rfp_name: string;
  year: string;
  outcome: "won" | "lost" | "withdrawn" | "cancelled" | "no_decision" | "unknown" | null;
  reason: string | null;
  awarded_to: string | null;
  /** D-194 3c: the winning price or fee the debrief recorded, with its unit in words. */
  award_price: string | null;
  /** False for a bid the issuer cancelled before TSI submitted it (D-224): its approved answers are what there is to start from. */
  went_out: boolean;
}

type Rfp = typeof rfp_opportunities.$inferSelect;
type Dated = { o: Rfp; at: string };

/** This RFP, and every other RFP from the same client that came due before it, each with the date it went out or was due. */
function priorsOf(db: Db, rfp_id: string): { rfp: Rfp; priors: Dated[]; receipts: Map<string, string> } | null {
  const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  if (!rfp) return null;
  const key = clientKey(rfp.issuer_name);
  if (!key) return null;
  const receipts = new Map(
    db.select({ rfp_id: submission_receipts.rfp_id, at: submission_receipts.submitted_at }).from(submission_receipts).all().map((r) => [r.rfp_id, r.at] as const),
  );
  const priors = db
    .select()
    .from(rfp_opportunities)
    // D-132: a practice RFP is never "last time".
    .where(and(ne(rfp_opportunities.rfp_id, rfp_id), notPractice(rfp_opportunities.rfp_id)))
    .all()
    .filter((o) => clientKey(o.issuer_name) === key || (rfp.account_id && o.account_id === rfp.account_id))
    .map((o) => ({ o, at: receipts.get(o.rfp_id) ?? o.submission_deadline ?? o.created_at }))
    // Only bids due before this one: "last time", not a later rebid.
    .filter(({ at }) => at < (rfp.submission_deadline ?? "9999"))
    .sort((a, b) => b.at.localeCompare(a.at));
  return { rfp, priors, receipts };
}

function describeBid(db: Db, prior: Dated, went_out: boolean): LastBid {
  const outcome = db
    .select()
    .from(outcome_records)
    .where(eq(outcome_records.rfp_id, prior.o.rfp_id))
    .orderBy(desc(outcome_records.confirmed_at))
    .get();
  const debrief = db.select().from(debriefs).where(eq(debriefs.rfp_id, prior.o.rfp_id)).orderBy(desc(debriefs.recorded_at)).get();
  const state = prior.o.lifecycle_state;
  const fromState = state === "won_closed" ? "won" : state === "lost_closed" ? "lost" : state === "cancelled_closed" ? "cancelled" : null;
  return {
    rfp_id: prior.o.rfp_id,
    rfp_name: prior.o.rfp_name,
    year: prior.at.slice(0, 4),
    outcome: outcome?.final_outcome ?? fromState,
    reason: outcome?.outcome_reason?.trim() || null,
    awarded_to: debrief?.awarded_to?.trim() || null,
    award_price: debrief?.award_price?.trim() || null,
    went_out,
  };
}

function lastSent(db: Db, rfp_id: string): Dated | null {
  const p = priorsOf(db, rfp_id);
  return p?.priors.find(({ o }) => SENT.includes(o.lifecycle_state) || p.receipts.has(o.rfp_id)) ?? null;
}

/**
 * D-224. The newest bid to this client that the issuer cancelled before TSI submitted it, and that
 * has approved answers. Clients often reissue a cancelled RFP, and those answers are TSI's latest
 * words on its questions. A duplicate is the same bid entered twice, so it never counts (D-145).
 */
function lastCancelled(db: Db, rfp_id: string): Dated | null {
  const p = priorsOf(db, rfp_id);
  if (!p) return null;
  const dups = duplicateIds(db);
  const cancelled = p.priors.filter(({ o }) => o.lifecycle_state === "cancelled_closed" && !p.receipts.has(o.rfp_id) && !dups.has(o.rfp_id));
  if (!cancelled.length) return null;
  const answered = new Set(
    db
      .select({ rfp_id: response_items.rfp_id })
      .from(response_items)
      .where(and(inArray(response_items.rfp_id, cancelled.map(({ o }) => o.rfp_id)), inArray(response_items.status, [...APPROVED_STATUSES])))
      .all()
      .map((r) => r.rfp_id),
  );
  return cancelled.find(({ o }) => answered.has(o.rfp_id)) ?? null;
}

/** The most recent other RFP from the same client that TSI submitted, or null. */
export function lastBid(db: Db, rfp_id: string): LastBid | null {
  const prior = lastSent(db, rfp_id);
  return prior ? describeBid(db, prior, true) : null;
}

/** The bid to start from: the last submission, or a cancelled bid with approved answers when that came later (D-224). */
export function reuseSource(db: Db, rfp_id: string): LastBid | null {
  const sent = lastSent(db, rfp_id);
  const cancelled = lastCancelled(db, rfp_id);
  if (cancelled && (!sent || cancelled.at > sent.at)) return describeBid(db, cancelled, false);
  return sent ? describeBid(db, sent, true) : null;
}

/** The bids these matches start from, the cancelled one first: "the cancelled 2026 bid and the 2023 submission". */
export function matchesFrom(lt: Pick<LastTime, "bid">, matches: ReadonlyArray<Pick<LastTimeMatch, "from">>): string {
  const words = [...new Set(matches.map((m) => sourceWords(m.from)))];
  const first = sourceWords(lt.bid);
  return words.length ? words.sort((x, y) => Number(y === first) - Number(x === first)).join(" and ") : first;
}

/** "the 2023 submission", or "the cancelled 2026 bid" for one that never went out. */
export function sourceWords(b: Pick<LastBid, "year" | "went_out">): string {
  return b.went_out ? `the ${b.year} submission` : `the cancelled ${b.year} bid`;
}

/** "2023, lost on price" style: the year, then how it ended when that's known. */
export function lastBidPhrase(b: LastBid): string {
  const how = b.outcome && b.outcome !== "unknown" ? `, ${b.outcome.replace(/_/g, " ")}` : "";
  return `${b.year}${how}`;
}

/** A question's words for matching, stop words dropped. Build once when one question meets many. */
export const questionWords = (s: string) => new Set(s.toLowerCase().replace(/[^a-z0-9\s]/g, " ").split(/\s+/).filter((w) => w && !QUESTION_STOP_WORDS.has(w)));

/** Word overlap of two questions, 0 to 1. The same question reworded a little scores high. */
export function questionSimilarity(a: string, b: string): number {
  return wordSimilarity(questionWords(a), questionWords(b));
}

/** questionSimilarity over word sets already built. */
export function wordSimilarity(wa: Set<string>, wb: Set<string>): number {
  if (!wa.size || !wb.size) return 0;
  let shared = 0;
  for (const w of wa) if (wb.has(w)) shared += 1;
  return shared / (wa.size + wb.size - shared);
}

/** How close a question must be to count as the same one asked last time. */
export const SAME_QUESTION = 0.8;

/**
 * The answer versions a past RFP went out with, the one answer to
 * "what went out".
 * 1. The latest submission receipt names them (recordReceipt fills `shipped_response_item_ids`).
 * 2. A receipt from before those were kept, or none: each package export records the versions it
 *    wrote. The package is the last Word export and the last fill of each questionnaire up to the
 *    submission's authorization (the files it covers), or up to now when it went out without one.
 * Null when neither recorded them: a bid sent outside the app, or exported before exports kept them.
 */
export function shippedAnswers(db: Db, rfp_id: string): Set<string> | null {
  const receipt = db.select().from(submission_receipts).where(eq(submission_receipts.rfp_id, rfp_id)).orderBy(desc(submission_receipts.submitted_at)).get();
  if (receipt?.shipped_response_item_ids.length) return new Set(receipt.shipped_response_item_ids);
  const authorized = db
    .select({ sequence: workflow_events.sequence })
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, rfp_id), eq(workflow_events.event_type, "submission.authorized")))
    .orderBy(desc(workflow_events.sequence))
    .get();
  const exports = db
    .select()
    .from(workflow_events)
    .where(
      and(
        eq(workflow_events.rfp_id, rfp_id),
        inArray(workflow_events.event_type, ["export.docx_created", "export.xlsx_filled"]),
        ...(authorized ? [lte(workflow_events.sequence, authorized.sequence)] : []),
      ),
    )
    .orderBy(desc(workflow_events.sequence))
    .all();
  const files = new Set<string>();
  let shipped: Set<string> | null = null;
  for (const e of exports) {
    const file = e.event_type === "export.docx_created" ? "docx" : `xlsx:${e.related_object_id}`;
    if (files.has(file)) continue;
    files.add(file);
    const ids = (e.metadata as { response_item_ids?: unknown }).response_item_ids;
    if (!Array.isArray(ids)) continue;
    shipped ??= new Set();
    for (const id of ids) if (typeof id === "string") shipped.add(id);
  }
  return shipped;
}

export interface LastTimeMatch {
  requirement_id: string;
  prior_requirement_id: string;
  /** What was sent: the answers the bid went out with (shippedAnswers), or else the latest approved one. Null when neither exists. */
  sent: { response_item_id: string; response_text: string } | null;
  /** The post-mortem said to rework this answer before reusing it. */
  rework: boolean;
  /** This RFP already has a draft for the question. */
  drafted: boolean;
  /** The bid the match is from: the cancelled bid, or the last submission for a question the cancelled bid has no approved answer to (D-224). */
  from: LastBid;
}

export interface LastTime {
  bid: LastBid;
  matches: LastTimeMatch[];
  /** Questions with no match in the last submission. */
  new_questions: number;
  /** Matched questions that can start from what was sent now. */
  ready: number;
}

const questionsOf = (db: Db, rfp_id: string) =>
  db.select().from(requirements).where(and(eq(requirements.rfp_id, rfp_id), eq(requirements.kind, "question"))).orderBy(asc(requirements.ordinal)).all();

/** Each of these questions matched against one earlier bid, with what that bid sent or approved for it. */
function matchBid(db: Db, mine: Array<typeof requirements.$inferSelect>, bid: LastBid, drafted: Set<string>): Map<string, LastTimeMatch> {
  const theirs = questionsOf(db, bid.rfp_id).map((q) => {
    const text = q.normalized_requirement || q.requirement_text;
    return { q, text, words: questionWords(text) };
  });
  const priorIds = theirs.map((t) => t.q.requirement_id);

  // The answers that went out (shippedAnswers); else the latest approved. A cancelled bid sent nothing, so only approved answers count.
  const shipped = bid.went_out ? shippedAnswers(db, bid.rfp_id) : null;
  const sentBy = new Map<string, { response_item_id: string; response_text: string; version: number }>();
  if (priorIds.length) {
    for (const r of db.select().from(response_items).where(inArray(response_items.requirement_id, priorIds)).all()) {
      if (shipped ? !shipped.has(r.response_item_id) : !isApprovedStatus(r.status)) continue;
      const had = sentBy.get(r.requirement_id);
      if (!had || had.version < r.version) sentBy.set(r.requirement_id, { response_item_id: r.response_item_id, response_text: r.response_text, version: r.version });
    }
  }
  const marks = new Map<string, string>();
  for (const m of db.select().from(answer_outcome_marks).where(eq(answer_outcome_marks.rfp_id, bid.rfp_id)).orderBy(asc(answer_outcome_marks.marked_at)).all()) marks.set(m.requirement_id, m.mark);

  const matches = new Map<string, LastTimeMatch>();
  for (const q of mine) {
    const text = q.normalized_requirement || q.requirement_text;
    const words = questionWords(text);
    let best: { id: string; score: number } | null = null;
    for (const t of theirs) {
      const score = t.text === text ? 1 : wordSimilarity(words, t.words);
      if (score >= SAME_QUESTION && (!best || score > best.score)) best = { id: t.q.requirement_id, score };
    }
    if (!best) continue;
    const sent = sentBy.get(best.id);
    matches.set(q.requirement_id, {
      requirement_id: q.requirement_id,
      prior_requirement_id: best.id,
      sent: sent ? { response_item_id: sent.response_item_id, response_text: sent.response_text } : null,
      rework: marks.get(best.id) === "rework",
      drafted: drafted.has(q.requirement_id),
      from: bid,
    });
  }
  return matches;
}

/**
 * The last bid to this client, and which of this RFP's questions it already answered. When that
 * bid is a cancelled one (D-224), a question it has no approved answer to falls back to the last
 * submission's, so a cancelled bid with a few answers approved never hides what was sent before.
 */
export function lastTime(db: Db, rfp_id: string): LastTime | null {
  const bid = reuseSource(db, rfp_id);
  if (!bid) return null;
  const mine = questionsOf(db, rfp_id);
  const drafted = new Set(db.select({ id: response_items.requirement_id }).from(response_items).where(eq(response_items.rfp_id, rfp_id)).all().map((r) => r.id));
  const first = matchBid(db, mine, bid, drafted);
  const sentBid = bid.went_out ? null : lastBid(db, rfp_id);
  const fallback = sentBid ? matchBid(db, mine, sentBid, drafted) : new Map<string, LastTimeMatch>();

  const matches: LastTimeMatch[] = [];
  for (const q of mine) {
    const a = first.get(q.requirement_id);
    const b = fallback.get(q.requirement_id);
    const m = a?.sent ? a : b?.sent ? b : (a ?? b);
    if (m) matches.push(m);
  }
  return {
    bid,
    matches,
    new_questions: mine.length - matches.length,
    ready: matches.filter((m) => m.sent && !m.rework && !m.drafted).length,
  };
}

/**
 * A person starts the matched questions from what was sent last time. Each becomes version 1
 * of a draft with the old answer, its claims and sources, and no checks run yet, so it goes
 * through governance checks and approval like any other draft. Questions the post-mortem
 * marked for rework, and questions that already have a draft, are left alone.
 */
export function startFromLastTime(db: Db, input: { rfp_id: string; actor_id: string }, now: Date = new Date()): { ok: boolean; message: string } {
  if (!input.actor_id) return { ok: false, message: "Starting from last time needs a named person." };
  const refusal = draftingRefusal(db, input.rfp_id, now);
  if (refusal) return { ok: false, message: refusal };
  const lt = lastTime(db, input.rfp_id);
  if (!lt) return { ok: false, message: "TSI has not submitted to this client before." };
  // D-196: a question whose list waits on a confirm is left for after it.
  const held = heldByList(db, input.rfp_id);
  const todo = lt.matches.filter((m) => m.sent && !m.rework && !m.drafted && !held.has(m.requirement_id));
  if (!todo.length) return { ok: false, message: held.size ? refusal_("list_not_confirmed", { file: [...held.values()][0] }).message : `Every question that matches ${sourceWords(lt.bid)} already has a draft.` };

  const at = now.toISOString();
  const correlation_id = `last-time-${input.rfp_id}-${now.getTime()}`;
  const priors = new Map(
    db
      .select()
      .from(response_items)
      .where(inArray(response_items.response_item_id, todo.map((m) => m.sent!.response_item_id)))
      .all()
      .map((r) => [r.response_item_id, r] as const),
  );
  let started = 0;
  const bySource = new Map<string, number>();
  const refused: string[] = [];
  for (const m of todo) {
    const prior = priors.get(m.sent!.response_item_id)!;
    // Someone may have drafted this question since lastTime read it: then version 1 is theirs, and it stays.
    const written = writeVersion(db, { requirement_id: m.requirement_id }, () => {
      const row = db
        .insert(response_items)
        .values({
          rfp_id: input.rfp_id,
          requirement_id: m.requirement_id,
          version: 1,
          // D-233: the graphics were the other RFP's exhibits, so only the words come along.
          response_text: withoutFigures(prior.response_text),
          status: "drafted",
          source_content_item_ids: prior.source_content_item_ids,
          source_reference_ids: prior.source_reference_ids,
          claims: prior.claims,
          unsupported_inferences: [],
          required_domain_reviews: prior.required_domain_reviews,
          edited_by: input.actor_id,
          edited_at: at,
          change_history: [{ at, actor_id: input.actor_id, action: REUSED_ACTION }],
        })
        .returning()
        .get();
      recordEvent(db, {
        rfp_id: input.rfp_id,
        event_type: "response_item.drafted",
        actor_type: "user",
        actor_id: input.actor_id,
        correlation_id,
        new_state: "drafted",
        related_object_type: "response_item",
        related_object_id: row.response_item_id,
        metadata: {
          requirement_id: m.requirement_id,
          version: 1,
          source: "last_time",
          from_rfp_id: m.from.rfp_id,
          from_rfp_name: m.from.rfp_name,
          from_year: m.from.year,
          ...(m.from.went_out ? {} : { from_cancelled: true }),
          from_response_item_id: prior.response_item_id,
          // Started on an Ask turn's card, with what Undo this turn checks before it withdraws the draft.
          ...(turnPerson() ? turnDrafted(db, m.requirement_id, prior.response_text) : {}),
        },
      });
      db.update(requirements).set({ status: "drafted" }).where(eq(requirements.requirement_id, m.requirement_id)).run();
    });
    if (written.ok) {
      started++;
      bySource.set(sourceWords(m.from), (bySource.get(sourceWords(m.from)) ?? 0) + 1);
    }
    else refused.push(written.error);
  }
  if (!started) return { ok: false, message: refused[0] ?? "Nothing was started." };
  const rest = lt.new_questions;
  return {
    ok: true,
    message: `${[...bySource].sort((x, y) => Number(y[0] === sourceWords(lt.bid)) - Number(x[0] === sourceWords(lt.bid))).map(([from, n], i) => (i ? `${n} from ${from}` : `${n} ${n === 1 ? "answer starts" : "answers start"} from ${from}`)).join(" and ")}. ${rest} new ${rest === 1 ? "question is" : "questions are"} left to draft.${
      refused.length ? ` ${refused.length} ${refused.length === 1 ? "question was" : "questions were"} drafted by someone else meanwhile and kept their version.` : ""
    }`,
  };
}

/** Where a reused draft came from, for the answer's header: "From the 2023 submission". */
export function reusedFrom(db: Db, response_item_id: string): { rfp_id: string; rfp_name: string; year: string; went_out: boolean } | null {
  const ev = db
    .select({ metadata: workflow_events.metadata })
    .from(workflow_events)
    .where(and(eq(workflow_events.related_object_id, response_item_id), eq(workflow_events.event_type, "response_item.drafted")))
    .orderBy(desc(workflow_events.sequence))
    .get();
  const m = ev?.metadata as { source?: string; via?: string; from_rfp_id?: string; from_rfp_name?: string; from_year?: string; from_cancelled?: boolean } | undefined;
  // `source` since WO-ask; a draft reused before then says so under `via`.
  if (!m || (m.source ?? m.via) !== "last_time" || !m.from_rfp_id) return null;
  return { rfp_id: m.from_rfp_id, rfp_name: m.from_rfp_name ?? "", year: m.from_year ?? "", went_out: !m.from_cancelled };
}
