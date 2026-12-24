import { log } from "@/lib/log/logger";
import { liveReceipts, rfpsWithLiveReceipt } from "@/lib/export/receipts";
import { policy } from "@/config/policy";
import { createHash } from "node:crypto";
import { diffWords } from "diff";
import { and, desc, eq, inArray, isNotNull, like, sql } from "drizzle-orm";
import type { CertificationSet } from "@/lib/governance/certification-set";
import { readCertificationSet } from "@/lib/governance/certifications-fact";
import type { Db } from "@/lib/domain/db";
import { content_items, people, requirements, response_items, rfp_opportunities, shipped_answers, sme_questions, workflow_events, type GovernanceFlag } from "@/lib/domain/schema";
import { isAnswerWords } from "@/lib/review/verdict-words";
import { certificationCheck } from "@/lib/governance/certifications";
import type { DiffPart } from "@/lib/export/changes-view";
import { citedOrder, stripMarkers } from "@/lib/export/word-tags";
import { withoutFigures } from "@/lib/exhibits/figures";
import { domainTagsFor } from "@/lib/retrieve/domains";
import { FOLD_LEXICAL, JUDGE_BAND_MIN, interchangeableQuestion, jaccard, qualityFlags, shingles, type RefineState } from "@/lib/retrieve/refine";
import { readNoul } from "@/lib/ai-gateway/judge-read";
import { storedJudgeRead } from "@/lib/ai-gateway/judge";
import { withCurrentProof } from "@/lib/governance/registry";
import { estimateInputTokens, jevCostUsd } from "@/lib/ai-gateway/spend";
import type { JudgeFeature, JudgeResult } from "@/lib/ai-gateway/contracts";
import { plainText } from "@/lib/text/rich";
import { searchContent } from "@/lib/retrieve/search";
import { outcomeSignals, type OutcomeSignal } from "@/lib/outcomes/signals";
import { actorName } from "@/lib/shell/people";
import { createContentItem, editContentItem } from "./edit";
import { editProposals, lastEditSweep } from "./edit-proposals";
import { factEditCount } from "@/lib/facts/edits";
import { notPractice } from "@/lib/tour/practice-scope";
import { notDuplicate } from "@/lib/rfp/duplicates";
import { isRetired } from "@/lib/domain/trust-sets";
import { lastAppEditsExcept, pieceQuestion, trueAsOf } from "./shipped";
import { ADDED_BID_PREFIX, isAddedBid } from "./proposal-upload";
import { libraryStamp } from "./fingerprint";
import { heldMatches, inSlices } from "./held-matches";
import { flagNames, mentionOf } from "./inbox-hold";
import { recordEvent } from "@/lib/domain/events";
import { txDb } from "@/lib/domain/tx";
import { keptPerFile } from "@/lib/domain/kept-per-file";
import { peopleNames } from "@/lib/people/roster";
import { tsiDay } from "@/lib/time/days";
import { APPROVED_STATUSES } from "@/lib/review/approved";
import { APPROVED_CURRENT } from "@/lib/domain/latest-version";
import { finalOverrides, type FinalOverrides } from "./final-pairs";
import { rfpShortName } from "@/lib/rfp/short-name";
import { receiptIsNext } from "@/lib/rfp/past-deadline";
import { undoneDecisionIds } from "./inbox-undo";
import { newBatchId, writeTrustBatch } from "./bulk";
import { CHANGED_AFTER_SENT, asSentCondition, sameWords, sentLabel, type AddTrust } from "./add-trust";
import type { FromRfps } from "./edit";
import { rowNamesFor } from "@/lib/extract/row-name";
import { entryBody, entryTitle } from "./new-entry";

/**
 * The library's way back in (D-028). An answer a person approved on an RFP, or an answer an expert
 * sent, is the newest thing TSI has said on that question, and it would otherwise stay on its RFP.
 * The inbox offers each one to the library: close to an existing entry, it proposes that
 * entry's next version; otherwise a new entry. A person decides every one. Accepting writes
 * the ordinary `content.created` or `content.edited` event carrying the candidate id, and
 * dismissing writes `content.candidate_dismissed`, so the inbox is derived from what exists
 * and needs no table. Nothing here raises trust: a new entry starts unreviewed, and new words
 * on an approved entry send it back to review, the same as any edit.
 * D-156: a third source is a shipped proposal's rewording of an entry, sent after the entry was
 * last true (D-152), offered as that entry's next version.
 * D-254: a proposal a person added from the Library also offers the answers the Library has
 * nothing like, matched as an approved answer is. The past-year import's unmatched pieces are not
 * offered: most are the buyer's words or written for one bid.
 */

export type CandidateSource = "approved_answer" | "sme_answer" | "shipped_answer";

export interface InboxMatch {
  content_item_id: string;
  title: string;
  body: string;
  version: number;
  trust_status: string;
  similarity: number;
  /**
   * Between the judge band and the fold line, word overlap can't tell an update
   * from a different answer, so Jev's read of the pair decides (the refine pass's own question).
   * `null` when the pair is in that band and hasn't been read; absent outside it.
   */
  same?: number | null;
}

export type SentTo = { to: string; on: string };

export interface InboxCandidate {
  /** `response_item:<id>`, `sme_question:<id>` or `shipped_answer:<id>`. */
  id: string;
  source: CandidateSource;
  /** A shipped proposal's bid has an RFP only when the CRM's record of it was found. */
  rfp_id: string | null;
  /** For a shipped proposal, the buyer it went to. */
  rfp_name: string;
  /** D-254: the bid of a proposal a person added from the Library, so its answers sit together. */
  bid: string | null;
  /** Zoom-out step 5: a piece of a Signet bid's final whose words are not the version Signet sent (an edit made in Word). */
  changed_in_word?: true;
  requirement_id: string | null;
  label: string | null;
  place: number | null;
  question: string;
  text: string;
  by: string | null;
  at: string | null;
  /** `revise` when an entry is close enough that this reads as its next version. */
  kind: "create" | "revise";
  match: InboxMatch | null;
  sent?: SentTo | null;
  /** The issuer's name appears in the text, so it may be written for this client only. */
  names_client: string | null;
  domains: string[];
  lob: string;
  /**
   * Claims in these words that may not go into the library as they stand: a blocked
   * certification, or a figure the facts list disagrees with that the answer was approved over.
   */
  flags: GovernanceFlag[];
}

/** A candidate as a card shows it. */
export interface ShownCandidate extends InboxCandidate {
  /** The entry's words against the candidate's, for `revise`. */
  parts: DiffPart[] | null;
}

export interface Inbox {
  open: InboxCandidate[];
  /** Close matches in the middle band that only word overlap has read. */
  unread: number;
  /** Approved answers already in the library word for word (at the fold line). Not shown. */
  in_library: number;
}

const DECIDED_EVENTS = ["content.created", "content.edited", "content.candidate_dismissed", "content.candidate_replaced"] as const;
const GENERIC = new Set(["the", "of", "and", "for", "county", "city", "state", "department", "dept", "office", "agency", "authority", "district", "board", "commission", "services", "service", "health", "university", "college", "inc", "llc", "corp", "corporation", "company", "group", "public", "government", "division", "bureau"]);

/** A distinctive word of the issuer's name that the text uses, e.g. "Maricopa" in "Maricopa County". */
export function issuerNamedIn(issuer: string, text: string): string | null {
  const lower = ` ${text.toLowerCase().replace(/[^a-z0-9]+/g, " ")} `;
  const whole = issuer.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  if (whole && lower.includes(` ${whole} `)) return issuer;
  const words = whole.split(" ").filter((w) => w.length >= 4 && !GENERIC.has(w));
  return words.some((w) => lower.includes(` ${w} `)) ? issuer : null;
}

/** Candidate ids a person already decided: added, used for an update, or dismissed. Edit proposals share them. */
export function decidedIds(db: Db): Set<string> {
  // D-572: a carry decision a taken-back receipt undid does not count, so the answer comes back with a new receipt.
  const rows = db
    .select({ id: workflow_events.event_id, c: sql<string>`json_extract(${workflow_events.metadata}, '$.candidate')` })
    .from(workflow_events)
    .where(
      and(
        inArray(workflow_events.event_type, [...DECIDED_EVENTS]),
        sql`json_extract(${workflow_events.metadata}, '$.candidate') IS NOT NULL`,
        sql`not exists (select 1 from workflow_events w, json_each(w.metadata, '$.undecided') j where w.event_type = 'submission.receipt_withdrawn' and j.value = ${workflow_events.event_id} and not exists (select 1 from workflow_events r where json_extract(r.metadata, '$.reverses') = w.event_id))`,
      ),
    )
    .all();
  // D-566: a decision an Undo took back does not count, so its answer is offered again.
  const undone = undoneDecisionIds(db);
  return new Set(rows.filter((r) => !undone.has(r.id)).map((r) => r.c));
}

type Raw = Omit<InboxCandidate, "kind" | "match" | "names_client" | "domains" | "flags"> & { cited: string[]; issuer: string; stored: GovernanceFlag[] };


/**
 * The flags that still hold for these words: every blocked certification the check
 * finds now (free), and each contradicted figure or expanded promise the answer was approved over,
 * while its words are still in the text. Editing them out clears them.
 */
export function openClaimFlags(text: string, stored: GovernanceFlag[], certifications: CertificationSet): GovernanceFlag[] {
  const blocked = certificationCheck(text, certifications).filter((f) => f.verdict === "blocked");
  const held = stored.filter((f) => {
    if (f.verdict !== "red") return false;
    if (f.kind === "number_check") {
      const m = mentionOf(f);
      return !!m && text.includes(m);
    }
    return f.kind === "promise_expansion" && !!f.claim_text && text.includes(f.claim_text.trim());
  });
  return [...blocked, ...held];
}

function sentDayByVersion(db: Db, rfp_ids: readonly string[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const r of liveReceipts(db, { rfp_ids: [...new Set(rfp_ids)] })) for (const id of r.shipped_response_item_ids) if (!out.has(id)) out.set(id, r.submitted_at.slice(0, 10));
  return out;
}

type Finals = FinalOverrides;
const NO_FINALS: Finals = { replaced: new Set(), repeats: new Set(), changed: new Set(), sent: new Map(), questions: new Map() };

/**
 * The latest version of each requirement's answer, when that version is approved or final. With `only`, those answers;
 * else, for From RFPs, the sent ones (`finals.sent`): D-566, an answer a submission receipt names was sent, and D-644, so
 * was one the bid's final holds while the bid has no receipt. One approved while the bid is drafted waits for either. The carry's preview under an answer (`carryLine`) reads one answer, sent or not.
 */
function approvedAnswers(db: Db, only?: string[], finals: Finals = NO_FINALS): Raw[] {
  // Zoom-out step 5: a sent version whose question the bid's final changed in Word leaves; the final's words are offered.
  const ids = only ?? [...finals.sent.keys()].filter((id) => !finals.replaced.has(id));
  if (!ids.length) return [];
  const proof = withCurrentProof(db);
  const questions = db.select({ id: response_items.requirement_id }).from(response_items).where(inArray(response_items.response_item_id, ids));
  // Rank each requirement's versions in SQL so only the latest one is loaded and parsed, not every version.
  const ranked = db
    .select({
      id: response_items.response_item_id,
      n: sql<number>`row_number() over (partition by ${response_items.requirement_id} order by ${response_items.version} desc, ${response_items.created_at} desc)`.as("n"),
    })
    .from(response_items)
    .innerJoin(requirements, eq(requirements.requirement_id, response_items.requirement_id))
    .innerJoin(rfp_opportunities, eq(rfp_opportunities.rfp_id, response_items.rfp_id))
    // D-132: practice RFPs stay out. Their answers are never offered to the library. D-145: nor are a duplicate's.
    // D-566: the sent list ranks among the sent versions, so a version made after the receipt does not hide the one sent.
    // Named answers rank among all versions of their own questions, never among every answer there is.
    .where(and(only ? inArray(response_items.requirement_id, questions) : inArray(response_items.response_item_id, ids), notPractice(response_items.rfp_id), notDuplicate(response_items.rfp_id)))
    .as("ranked");
  const rows = db
    .select({ r: response_items, q: requirements, rfp: rfp_opportunities })
    .from(ranked)
    .innerJoin(response_items, eq(response_items.response_item_id, ranked.id))
    .innerJoin(requirements, eq(requirements.requirement_id, response_items.requirement_id))
    .innerJoin(rfp_opportunities, eq(rfp_opportunities.rfp_id, response_items.rfp_id))
    .where(and(eq(ranked.n, 1), inArray(response_items.status, [...APPROVED_STATUSES]), inArray(response_items.response_item_id, ids)))
    .orderBy(desc(response_items.version), desc(response_items.created_at))
    .all();
  const roster = peopleNames(db);
  const names = rowNamesFor(db, rows.map(({ q }) => q.requirement_id));
  const sentOn = sentDayByVersion(db, rows.map(({ rfp }) => rfp.rfp_id));
  return rows
    .map(({ r, q, rfp }) => ({
      id: `response_item:${r.response_item_id}`,
      source: "approved_answer" as const,
      rfp_id: rfp.rfp_id,
      rfp_name: rfp.rfp_name,
      bid: null,
      requirement_id: q.requirement_id,
      label: names.get(q.requirement_id)!,
      place: q.ordinal,
      question: q.requirement_text,
      // The drafter's citation markers point at this RFP's sources; the library copy reads clean.
      // D-233: a graphic is the RFP's own exhibit, never the library's words.
      text: withoutFigures(stripMarkers(r.response_text)),
      by: r.owner_approved_by ? actorName(r.owner_approved_by, roster) : null,
      at: r.final_approved_at ?? r.owner_approved_at,
      lob: rfp.line_of_business,
      cited: [...new Set([...r.source_content_item_ids, ...citedOrder(r.response_text)])],
      issuer: rfp.issuer_name,
      sent: sentOn.has(r.response_item_id) ? { to: rfp.issuer_name, on: sentOn.get(r.response_item_id)! } : null,
      stored: proof(r.governance_flags),
    }));
}

/**
 * expert answers. One whose question has an approved answer is left out: the approved answer is
 * what the SME's words became, and it is offered instead.
 */
function smeAnswers(db: Db, approvedRequirements: Set<string>): Raw[] {
  const found = db
    .select({ s: sme_questions, q: requirements, rfp: rfp_opportunities, name: people.name })
    .from(sme_questions)
    .innerJoin(rfp_opportunities, eq(rfp_opportunities.rfp_id, sme_questions.rfp_id))
    .leftJoin(requirements, eq(requirements.requirement_id, sme_questions.requirement_id))
    .leftJoin(people, eq(people.person_id, sme_questions.sme_person_id))
    .where(and(eq(sme_questions.status, "answered"), isNotNull(sme_questions.answer_text), notPractice(sme_questions.rfp_id), notDuplicate(sme_questions.rfp_id)))
    .all()
    .filter(({ s }) => isAnswerWords(s.verdict) && !(s.requirement_id && approvedRequirements.has(s.requirement_id)));
  const names = rowNamesFor(db, found.flatMap(({ q }) => (q ? [q.requirement_id] : [])));
  return found
    .map(({ s, q, rfp, name }) => ({
      id: `sme_question:${s.sme_question_id}`,
      source: "sme_answer" as const,
      rfp_id: rfp.rfp_id,
      rfp_name: rfp.rfp_name,
      bid: null,
      requirement_id: s.requirement_id,
      label: q ? names.get(q.requirement_id)! : null,
      place: q?.ordinal ?? null,
      question: q?.requirement_text ?? s.subject,
      text: withoutFigures(s.answer_text ?? ""),
      by: name,
      at: s.answered_at,
      lob: rfp.line_of_business,
      cited: [],
      issuer: rfp.issuer_name,
      sent: null,
      stored: [],
    }));
}

/** Zoom-out step 5: a proposal tied to an RFP is that RFP's bid, so its answers carry the RFP's name (inbox-bids.ts). */
function rfpNamesOf(db: Db, rows: ReadonlyArray<{ rfp_id: string | null; bid_key: string }>): (s: { rfp_id: string | null; bid_key: string; buyer: string }) => string {
  const ids = [...new Set(rows.flatMap((r) => (r.rfp_id && isAddedBid(r.bid_key) ? [r.rfp_id] : [])))];
  const names = new Map(ids.length ? db.select({ id: rfp_opportunities.rfp_id, name: rfp_opportunities.rfp_name }).from(rfp_opportunities).where(inArray(rfp_opportunities.rfp_id, ids)).all().map((r) => [r.id, r.name]) : []);
  return (s) => (s.rfp_id && isAddedBid(s.bid_key) && names.get(s.rfp_id)) || s.buyer;
}

/**
 * D-156. Shipped proposals that reworded an entry after it was last true: one per entry, the
 * latest bid's words. The entry's date is worked out now, so an edit since the import (or
 * taking these words) drops it. Once a person decides an entry's latest rewording, older bids'
 * words for it aren't offered; a later bid's are.
 */
function shippedRewordings(db: Db, decided: Set<string>, finals: Finals): Array<{ raw: Raw; match: InboxMatch }> {
  // Zoom-out step 5: a piece of a final that only repeats the version Signet sent is that version, offered once.
  const rows = db
    .select({ s: shipped_answers, e: content_items })
    .from(shipped_answers)
    .innerJoin(content_items, eq(content_items.content_item_id, shipped_answers.content_item_id))
    .where(eq(shipped_answers.match, "newer"))
    .all();
  if (!rows.length) return [];
  const edits = lastAppEditsExcept(db, [...new Set(rows.map((r) => r.e.content_item_id))]);
  const latest = new Map<string, (typeof rows)[number]>();
  for (const r of rows) {
    if (r.e.content_type === "attachment" || isRetired(r.e.trust_status)) continue;
    if (r.s.shipped_on <= trueAsOf(r.e, edits(r.e.content_item_id, r.s.rfp_id))) continue;
    const prev = latest.get(r.e.content_item_id);
    if (!prev || r.s.shipped_on > prev.s.shipped_on || (r.s.shipped_on === prev.s.shipped_on && (r.s.match_score ?? 0) > (prev.s.match_score ?? 0))) latest.set(r.e.content_item_id, r);
  }
  const nameOf = rfpNamesOf(db, [...latest.values()].map(({ s }) => s));
  return [...latest.values()]
    .filter(({ s }) => !decided.has(`shipped_answer:${s.shipped_answer_id}`) && !finals.repeats.has(s.shipped_answer_id))
    .map(({ s, e }) => ({
      // D-597: the question the piece answers, or its section's heading, so the read compares it with the entry's.
      raw: {
        id: `shipped_answer:${s.shipped_answer_id}`,
        source: "shipped_answer" as const,
        rfp_id: s.rfp_id,
        rfp_name: nameOf(s),
        bid: isAddedBid(s.bid_key) ? s.bid_key : null,
        ...(finals.changed.has(s.shipped_answer_id) && { changed_in_word: true as const }),
        requirement_id: null,
        label: s.section || null,
        place: null,
        question: finals.questions.get(s.shipped_answer_id) ?? pieceQuestion(s),
        text: withoutFigures(s.answer_text),
        by: null,
        at: s.shipped_on,
        lob: s.line_of_business ?? e.line_of_business_tags[0] ?? "OTHER",
        cited: [],
        issuer: s.buyer,
        sent: s.shipped_on ? { to: s.buyer, on: s.shipped_on } : null,
        stored: [],
      },
      match: { content_item_id: e.content_item_id, title: e.title, body: e.content_text_or_reference, version: e.version, trust_status: e.trust_status, similarity: s.match_score ?? 0 } as InboxMatch,
    }))
    .map((r) => {
      // D-597: Update is offered on the Inbox's stored read that the two are the same answer. Until it is read, the
      // rewording waits as unread (Check which are the same answer reads it); one read as another answer is not offered.
      const stored = storedJudgeRead(db, pairState(r.match, r.raw), [interchangeableQuestion()]);
      r.match.same = stored ? readNoul(stored, "interchangeable") : null;
      return r;
    })
    .filter(({ match }) => match.same == null || match.same >= policy.library.fold_accept.value);
}

/** Shorter than this, an unmatched piece is a label or a one-word reply, not an answer worth an entry. */
const ADDED_MIN_CHARS = 40;

/**
 * D-254. Answers in a proposal a person added that no entry shares wording with (D-152's "new").
 * Each is matched the way an approved answer is, so a paraphrase still reads as an entry's next version.
 */
function addedNewAnswers(db: Db, decided: Set<string>, finals: Finals): Raw[] {
  const rows = db
    .select()
    .from(shipped_answers)
    .where(and(eq(shipped_answers.match, "new"), like(shipped_answers.bid_key, `${ADDED_BID_PREFIX}%`)))
    .all();
  const nameOf = rfpNamesOf(db, rows);
  return rows
    .filter((s) => !decided.has(`shipped_answer:${s.shipped_answer_id}`) && !finals.repeats.has(s.shipped_answer_id) && plainText(s.answer_text).trim().length >= ADDED_MIN_CHARS)
    .map((s) => ({
      id: `shipped_answer:${s.shipped_answer_id}`,
      source: "shipped_answer" as const,
      rfp_id: s.rfp_id,
      rfp_name: nameOf(s),
      bid: s.bid_key,
      ...(finals.changed.has(s.shipped_answer_id) && { changed_in_word: true as const }),
      requirement_id: null,
      label: s.section || null,
      place: null,
      question: finals.questions.get(s.shipped_answer_id) ?? s.question,
      text: withoutFigures(s.answer_text),
      by: null,
      at: s.shipped_on,
      lob: s.line_of_business ?? "OTHER",
      cited: [],
      issuer: s.buyer,
      sent: s.shipped_on ? { to: s.buyer, on: s.shipped_on } : null,
      stored: [],
    }));
}

/** The closest usable entry: the answer's own sources first, then what the question finds. */
function closestNow(db: Db, raw: Raw, signals: Map<string, OutcomeSignal>): InboxMatch | null {
  const ids = new Set(raw.cited);
  for (const hit of searchContent(db, { query: raw.question, usableOnly: true, limit: 5, snippets: false, signals })) ids.add(hit.content_item_id);
  if (ids.size === 0) return null;
  const rows = db.select().from(content_items).where(inArray(content_items.content_item_id, [...ids])).all();
  // A folded duplicate stands for its canonical entry.
  const canon = new Set(rows.map((r) => ((r.metadata as { refine?: RefineState }).refine?.duplicate_of) ?? r.content_item_id));
  const entries = db.select().from(content_items).where(inArray(content_items.content_item_id, [...canon])).all();
  const mine = shingles(raw.text);
  let best: InboxMatch | null = null;
  for (const e of entries) {
    if (e.content_type === "attachment" || isRetired(e.trust_status)) continue;
    const similarity = Math.round(jaccard(mine, shingles(e.content_text_or_reference)) * 100) / 100;
    if (!best || similarity > best.similarity) best = { content_item_id: e.content_item_id, title: e.title, body: e.content_text_or_reference, version: e.version, trust_status: e.trust_status, similarity };
  }
  if (best && best.similarity >= JUDGE_BAND_MIN && best.similarity < FOLD_LEXICAL) {
    // Only a stored read: the page never calls a model. "Read with Jev" fills these in.
    const stored = storedJudgeRead(db, pairState(best, raw), [interchangeableQuestion()]);
    best.same = stored ? readNoul(stored, "interchangeable") : null;
  }
  return best;
}

const PAIR_CHARS = 3_000;

/** The refine pass's pair shape (A the entry, B the candidate), so a read is the same question it asks. */
function pairState(entry: Pick<InboxMatch, "title" | "body">, raw: Pick<Raw, "question" | "text">): Record<string, unknown> {
  return {
    question_a: entry.title.slice(0, 500),
    answer_a: plainText(entry.body).slice(0, PAIR_CHARS),
    question_b: raw.question.slice(0, 500),
    answer_b: plainText(raw.text).slice(0, PAIR_CHARS),
  };
}

/**
 * Each candidate's closest entry, worked out once per candidate (its words and sources). When the library changes, a
 * request reads the match it holds and the held ones are worked out again in the background (`held-matches.ts`):
 * one approval that reaches the library no longer makes the next page search the library once per candidate.
 */
const matches = heldMatches<Raw, InboxMatch | null>({
  name: "inbox",
  // Move this whenever closestNow, its thresholds or InboxMatch change, so a deploy never reads the older code's rows.
  version: 1,
  key: (raw) => createHash("sha1").update(JSON.stringify([raw.id, raw.question, raw.text, raw.cited])).digest("hex"),
  stamp: libraryStamp,
  matcher: (db) => {
    let signals: Map<string, OutcomeSignal> | null = null;
    return (raw) => closestNow(db, raw, (signals ??= outcomeSignals(db)));
  },
});

/**
 * `fresh` for a caller that acts on a match with no person looking at it: the carry into the library, a paid read, a
 * bulk approval, and a decision, which acts on the one candidate it decides.
 */
type Fresh = boolean | ((raw: Raw) => boolean);
const closestFor = (db: Db, fresh: Fresh = false): ((raw: Raw) => InboxMatch | null) => matches.reader(db, { fresh });

/** For the cards on screen only: comparing two long answers word by word can take a third of a second. */
export function asShown(c: InboxCandidate): ShownCandidate {
  const parts = c.kind === "revise" && c.match ? diffWords(c.match.body, c.text).map((p): DiffPart => ({ kind: p.added ? "add" : p.removed ? "del" : "same", text: p.value })) : null;
  return { ...c, parts };
}

const pick = ({ id, source, rfp_id, rfp_name, bid, changed_in_word, requirement_id, label, place, question, text, by, at, lob, sent }: Raw) => ({ id, source, rfp_id, rfp_name, bid, ...(changed_in_word && { changed_in_word }), requirement_id, label, place, question, text, by, at, lob, sent: sent ?? null });

/** One answer as the Inbox offers it: the next version of its closest entry, or a new entry. */
function asCandidate(raw: Raw, match: InboxMatch | null, certifications: CertificationSet): InboxCandidate {
  // In the middle band Jev's read, when there is one, says whether it is the same answer.
  const revise = match !== null && match.similarity >= JUDGE_BAND_MIN && (match.same == null || match.same >= policy.library.fold_accept.value);
  return {
    ...pick(raw),
    kind: revise ? "revise" : "create",
    match: match && match.similarity >= JUDGE_BAND_MIN ? match : null,
    names_client: issuerNamedIn(raw.issuer, raw.text),
    domains: domainTagsFor("", `${raw.question} ${raw.text}`),
    flags: openClaimFlags(raw.text, raw.stored, certifications),
  };
}

/**
 * D-226. How the Inbox would offer one approved answer, with the entries it was drafted from,
 * whether or not a person already decided it. Null when it isn't the requirement's latest approved
 * version, is a practice or duplicate RFP's, or reads as no real answer.
 */
export const approvedCandidate = (db: Db, response_item_id: string): ApprovedCandidate | null => approvedCandidates(db, [response_item_id]).get(response_item_id) ?? null;

export type ApprovedCandidate = InboxCandidate & { cited: string[] };

/** `approvedCandidate` for many answers in one read, by answer id. */
export function approvedCandidates(db: Db, response_item_ids: string[], fresh: Fresh = true): Map<string, ApprovedCandidate> {
  const raws = approvedAnswers(db, response_item_ids).filter((raw) => !qualityFlags(raw.text).length);
  if (!raws.length) return new Map();
  const closest = closestFor(db, fresh);
  const certifications = readCertificationSet(db);
  return new Map(raws.map((raw) => [raw.id.slice("response_item:".length), { ...asCandidate(raw, closest(raw), certifications), cited: raw.cited }]));
}

/** Every answer the Inbox could offer and nobody decided: approved, an expert's, and an added proposal's new ones. */
function inboxRaws(db: Db, decided: Set<string>, finals: Finals = finalOverrides(db)): Raw[] {
  const answers = approvedAnswers(db, undefined, finals);
  const approvedReqs = new Set(answers.map((a) => a.requirement_id!));
  return [...answers, ...smeAnswers(db, approvedReqs), ...addedNewAnswers(db, decided, finals)].filter((r) => !decided.has(r.id) && qualityFlags(r.text).length === 0);
}

/**
 * At the server's start: works out in the background the stored matches the Inbox's candidates lack, so the first
 * pages after a deploy read them instead of working them all out inside a request.
 */
export function warmInboxMatches(db: Db): Promise<number> {
  return matches.warm(db, inboxRaws(db, decidedIds(db)));
}

/**
 * Works out fresh, in slices, the closest entry of each picked answer, or of every one waiting, so what follows reads
 * them at the library as it stands without holding the server for all of them (D-566).
 */
export function freshenCandidates(db: Db, ids?: readonly string[]): Promise<void> {
  const picked = ids && new Set(ids);
  const raws = inboxRaws(db, decidedIds(db)).filter((r) => !picked || picked.has(r.id));
  return inSlices(raws, () => closestFor(db, true));
}

/** The candidates the Inbox offers, with each one's closest entry, and its counts: everything but the words it shows. */
interface Offered {
  offered: Array<{ raw: Raw; match: InboxMatch | null }>;
  /** D-156: shipped proposals' rewordings, each its entry's next version. */
  rewordings: Array<{ raw: Raw; match: InboxMatch }>;
  unread: number;
  in_library: number;
}

/**
 * Right after an Undo a held match can still name what was put back. One that names an entry no longer in the library
 * is worked out again at once, and so is one that takes its answer off the list for an entry in other words by now.
 */
function standing(db: Db, found: Offered["offered"]): Offered["offered"] {
  const named = found.flatMap(({ match }) => (match && match.similarity >= JUDGE_BAND_MIN ? [match.content_item_id] : []));
  if (!named.length) return found;
  const entries = db.select({ id: content_items.content_item_id, version: content_items.version, trust: content_items.trust_status }).from(content_items).where(inArray(content_items.content_item_id, named)).all();
  const versions = new Map(entries.filter((e) => !isRetired(e.trust)).map((e) => [e.id, e.version] as const));
  const stands = (m: InboxMatch) => m.similarity < JUDGE_BAND_MIN || (m.similarity < FOLD_LEXICAL ? versions.has(m.content_item_id) : versions.get(m.content_item_id) === m.version);
  const closest = closestFor(db, true);
  return found.map((f) => (f.match && !stands(f.match) ? { raw: f.raw, match: closest(f.raw) } : f));
}

function offered(db: Db, fresh: Fresh = false): Offered {
  const decided = decidedIds(db);
  // Zoom-out step 5: what the finals override, worked out once for this read.
  const finals = finalOverrides(db);
  const raws = inboxRaws(db, decided, finals);
  let in_library = 0;
  let unread = 0;
  const out: Offered["offered"] = [];
  const closest = closestFor(db, fresh);
  for (const { raw, match } of standing(db, raws.map((raw) => ({ raw, match: closest(raw) })))) {
    if (match && match.similarity >= FOLD_LEXICAL && raw.source === "approved_answer") {
      in_library++;
      continue;
    }
    // An added proposal's answer at the fold line is already an entry's words; it isn't offered.
    if (match && match.similarity >= FOLD_LEXICAL && raw.source === "shipped_answer") continue;
    if (match?.same === null) unread++;
    out.push({ raw, match });
  }
  const rewordings = shippedRewordings(db, decided, finals).filter(({ raw }) => qualityFlags(raw.text).length === 0);
  unread += rewordings.filter(({ match }) => match.same === null).length;
  return { offered: out, rewordings, unread, in_library };
}

/** A bid whose approved answers wait on its receipt, and whether the receipt is the bid's next step. */
export type AwaitingBid = { rfp_id: string; name: string; approved: number; due_at: string | null; receipt_next: boolean };

/**
 * D-566: the RFPs with no receipt that have approved answers, which join From RFPs once the receipt is recorded.
 * The page says so, so a list that shrank does not read as answers lost. D-581: `receipt_next` marks a bid marked
 * sent or past its deadline (the bids Today asks "Did this go out?" or for the receipt), so the empty page can
 * name the one whose receipt would fill it. Latest due first: the bid people still remember, not one long past.
 */
export function approvalsAwaitingReceipt(db: Db, now: Date = new Date()): AwaitingBid[] {
  const rows = db
    .select({ rfp_id: response_items.rfp_id, approved: sql<number>`count(*)` })
    .from(response_items)
    .where(
      and(
        APPROVED_CURRENT,
        sql`${response_items.rfp_id} not in ${rfpsWithLiveReceipt}`,
        notPractice(response_items.rfp_id),
        notDuplicate(response_items.rfp_id),
      ),
    )
    .groupBy(response_items.rfp_id)
    .all();
  if (!rows.length) return [];
  const rfps = new Map(db.select().from(rfp_opportunities).where(inArray(rfp_opportunities.rfp_id, rows.map((r) => r.rfp_id))).all().map((r) => [r.rfp_id, r]));
  return rows
    .flatMap((r) => {
      const rfp = rfps.get(r.rfp_id);
      if (!rfp) return [];
      return [{ rfp_id: r.rfp_id, name: rfpShortName(rfp), approved: Number(r.approved), due_at: rfp.submission_deadline, receipt_next: receiptIsNext(rfp, now) }];
    })
    .sort((a, b) => (b.due_at ?? "").localeCompare(a.due_at ?? ""));
}

export function libraryInbox(db: Db, opts: { fresh?: Fresh } = {}): Inbox {
  const { offered: found, rewordings, unread, in_library } = offered(db, opts.fresh);
  const certifications = readCertificationSet(db);
  const open: InboxCandidate[] = found.map(({ raw, match }) => asCandidate(raw, match, certifications));
  for (const { raw, match } of rewordings) {
    open.push({
      ...pick(raw),
      kind: "revise",
      match,
      names_client: issuerNamedIn(raw.issuer, raw.text),
      domains: domainTagsFor("", `${raw.question} ${raw.text}`),
      flags: openClaimFlags(raw.text, [], certifications),
    });
  }
  open.sort((a, b) => (b.at ?? "").localeCompare(a.at ?? "") || a.question.localeCompare(b.question));
  return { open, unread, in_library };
}

/** At most this many close matches are read in one go (Jev only). */
const INBOX_READ_CAP = 100;

export type InboxJudge = (state: Record<string, unknown>, questions: ReturnType<typeof interchangeableQuestion>[], opts: { rfp_id: null; correlation_id: string; cache: true; feature?: JudgeFeature }) => Promise<JudgeResult>;

/**
 * Jev reads each close match in the middle band once (stored, so a read is never
 * paid for twice): the same answer stays an update, a different one becomes a new entry. The
 * Inbox reads the stored verdicts from then on.
 */
function inboxReadTodo(db: Db, fresh = false) {
  const decided = decidedIds(db);
  const finals = finalOverrides(db);
  const raws = inboxRaws(db, decided, finals);
  const closest = closestFor(db, fresh);
  const rewordings = shippedRewordings(db, decided, finals).filter(({ raw, match }) => match.same === null && qualityFlags(raw.text).length === 0);
  return [...raws.map((raw) => ({ raw, match: closest(raw), rewording: false })), ...rewordings.map((r) => ({ ...r, rewording: true }))].filter((x) => x.match?.same === null);
}

/** Tokens Jev reads around the pair: the question and its instructions. */
const JEV_QUESTION_TOKENS = 300;

/**
 * What "Check which are the same answer" will spend, said before the press.
 * The next capped slice, each pair at about four characters a token plus the question, at Jev's price.
 */
export function inboxReadEstimate(db: Db): { calls: number; usd: number } {
  const slice = inboxReadTodo(db).slice(0, INBOX_READ_CAP);
  // Each read priced on its own, as it is charged: a set price per call counts once per read.
  const usd = slice.reduce((sum, { raw, match }) => sum + jevCostUsd(estimateInputTokens(JSON.stringify(pairState(match!, raw))) + JEV_QUESTION_TOKENS), 0);
  return { calls: slice.length, usd };
}

export async function readInboxMatches(db: Db, judge: InboxJudge, correlation_id: string): Promise<{ read: number; failed: number; left: number }> {
  // The reads are paid for and stored against the entry's words, so they pair each answer with its entry as it is now.
  await freshenCandidates(db);
  const todo = inboxReadTodo(db, true);
  let read = 0;
  let failed = 0;
  let next = 0;
  const slice = todo.slice(0, INBOX_READ_CAP);
  const worker = async () => {
    while (next < slice.length) {
      const { raw, match } = slice[next++];
      try {
        const r = await judge(pairState(match!, raw), [interchangeableQuestion()], { rfp_id: null, correlation_id, cache: true, feature: "library_inbox" });
        if (readNoul(r, "interchangeable") === null) failed++;
        else read++;
      } catch {
        failed++;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(8, slice.length) }, worker));
  // The stored reads change what these matches say, so they are worked out again before the page reads them.
  try {
    await matches.refreshNow(db, slice.filter((x) => !x.rewording).map((x) => x.raw));
  } catch (err) {
    // The reads are stored; the background pass works these matches out at the next library change.
    log.error("library", "inbox matches not worked out after the reads", { err });
  }
  return { read, failed, left: Math.max(0, todo.length - slice.length) + failed };
}

/** One for pages and /api/shell, as the rail's acts are (shell/counts.ts). */
const inboxHeld = (db: Db) => keptPerFile(db, "inbox_count", (): { count: { sequence: number; rest: string; n: number } | null; recounting: boolean } => ({ count: null, recounting: false }));

/**
 * The rail's Inbox count. Every write that can change the inbox (an approval, an expert answer,
 * a library edit or import, a decision here) appends a workflow event, so the count is kept
 * until the event log moves on instead of re-matching every answer on every page. Repeated edits count too; a new sweep or a new day (a proposal can lapse) reads them again.
 * D-123: so do figures the registry says differently. Speed: with `defer`, new events alone hand back the held count
 * and count again after the response (about 0.46 s on live), as railActs does.
 */
export function inboxCountHeld(db: Db, now: Date = new Date(), defer?: (work: () => void) => void): { n: number; held: boolean } {
  const stamp = () => ({
    sequence: db.select({ s: sql<number>`coalesce(max(${workflow_events.sequence}), 0)` }).from(workflow_events).get()?.s ?? 0,
    // The held matches move without an event when the background pass works them out, so their generation is in the key.
    rest: `${lastEditSweep(db)?.job_id ?? ""}:${tsiDay(now)}:${matches.generation(db)}`,
  });
  const at = stamp();
  const held = inboxHeld(db);
  const hit = held.count;
  if (hit && hit.sequence === at.sequence && hit.rest === at.rest) return { n: hit.n, held: false };
  const count = (s: { sequence: number; rest: string }) => {
    const o = offered(db);
    const n = o.offered.length + o.rewordings.length + editProposals(db, now).proposals.length + factEditCount(db);
    held.count = { ...s, n };
    return n;
  };
  if (!defer || !hit || hit.rest !== at.rest) return { n: count(at), held: false };
  if (!held.recounting) {
    held.recounting = true;
    defer(() => {
      held.recounting = false;
      const s = stamp();
      if (held.count?.sequence !== s.sequence || held.count.rest !== s.rest) count(s);
    });
  }
  return { n: hit.n, held: true };
}

export const inboxCount = (db: Db, now: Date = new Date()): number => inboxCountHeld(db, now).n;

export type InboxDecision = { as: "new"; trust?: AddTrust } | { as: "update" } | { as: "dismiss"; note?: string };

/** What one decision wrote, or why it wrote nothing. */
export type Decided = { ok: true; message: string; content_item_id?: string; demoted?: boolean; /** D-643: approved as sent in the same press. */ approved?: boolean; /** D-643: why the checks left it unreviewed. */ held?: string } | { ok: false; message: string };


/**
 * One From RFPs decision on one candidate, written under the batch it belongs to (D-566), so the batch's Undo takes it
 * back. `text` and `title` are the words as a person edited them; by default the candidate's. A flagged claim never
 * stops the words (D-621, D-545): the person who adds them read the flags on the card, and the event records each one
 * still open as vouched for. The caller owns the transaction.
 */
export function writeDecision(
  db: Db,
  c: InboxCandidate,
  decision: InboxDecision,
  ctx: { batch_id: string; actor_id: string; via?: "app" | "ask"; text?: string; title?: string; pressed?: boolean },
): Decided {
  const [type, source_id] = c.id.split(":");
  const from =
    c.source === "approved_answer"
      ? `the approved answer to ${c.label} in ${c.rfp_name}`
      : c.source === "shipped_answer"
        ? `the proposal sent to ${c.rfp_name} (${c.at})`
        : `${c.by ?? "an expert"}'s answer for ${c.rfp_name}`;

  if (decision.as === "dismiss") {
    recordEvent(db, {
      correlation_id: ctx.batch_id,
      // The decision is the Library's, so the RFP's own state (closed after the bid) never holds its Undo.
      rfp_id: null,
      event_type: "content.candidate_dismissed",
      actor_type: "user",
      actor_id: ctx.actor_id,
      reason: decision.note?.trim() || null,
      related_object_type: type,
      related_object_id: source_id,
      metadata: { candidate: c.id, kind: c.kind, match: c.match?.content_item_id ?? null, rfp_id: c.rfp_id, from_rfps: ctx.batch_id },
    });
    return { ok: true, message: "Rejected. The library is unchanged." };
  }

  const body = (ctx.text ?? c.text).trim();
  // D-621: a flag is a warning a person read, never a stop. The claims still open go on the record with the add.
  const still = openClaimFlags(body, c.flags, readCertificationSet(db));
  const shipped = c.source === "shipped_answer" ? db.select().from(shipped_answers).where(eq(shipped_answers.shipped_answer_id, source_id)).get() : undefined;
  const from_rfps: FromRfps = {
    batch_id: ctx.batch_id,
    ...(shipped ? { shipped_before: { content_item_id: shipped.content_item_id, match: shipped.match, match_score: shipped.match_score } } : {}),
    ...(still.length ? { vouched: flagNames(still) } : {}),
  };
  if (decision.as === "update") {
    if (!c.match) return { ok: false, message: "There is no close entry to update. Add it as a new entry." };
    const r = editContentItem(db, {
      content_item_id: c.match.content_item_id,
      body,
      actor_id: ctx.actor_id,
      via: ctx.via ?? "app",
      note: `From ${from}.`,
      related_object_id: source_id,
      candidate: c.id,
      // Its Undo puts back the words and the trust before it, as a Save's does.
      entry_save: true,
      from_rfps,
    });
    if (!r.ok) return r;
    if (shipped) nowTheEntrys(db, source_id, r.item.content_item_id);
    return {
      ok: true,
      message: `Saved as version ${r.version} of "${r.item.title}".${r.demoted ? " It is back in To review until someone approves these words." : ""}`,
      content_item_id: r.item.content_item_id,
      demoted: r.demoted,
    };
  }

  const r = createContentItem(db, {
    writer_id: ctx.pressed ? (db.select({ id: people.person_id }).from(people).where(eq(people.person_id, ctx.actor_id)).get()?.id ?? null) : null,
    title: ctx.title?.trim() || entryTitle(c.question),
    body: entryBody(body),
    domain_tags: c.domains,
    line_of_business_tags: c.lob && c.lob !== "OTHER" ? [c.lob] : [],
    actor_id: ctx.actor_id,
    note: `From ${from}.`,
    origin: c.source === "approved_answer" ? "rfp_answer" : c.source === "shipped_answer" ? "shipped_proposal" : "sme_answer",
    origin_ref: source_id,
    candidate: c.id,
    from_rfps,
  });
  if (!r.ok) return r;
  if (shipped) nowTheEntrys(db, source_id, r.item.content_item_id);
  const id = r.item.content_item_id;
  // D-643: only a person's press approves, only unchanged sent words, with bulk's holds, in this decision's batch (one Undo).
  if (decision.trust === "unreviewed") return { ok: true, message: "Added to the library as unreviewed. Approve it on To review.", content_item_id: id };
  if (decision.trust !== "approve_as_sent" || !c.sent || !ctx.pressed) return { ok: true, message: "Added to the library, unreviewed.", content_item_id: id };
  if (sameWords(body) !== sameWords(c.text)) return { ok: true, message: `Added to the library, unreviewed: ${CHANGED_AFTER_SENT}.`, content_item_id: id, held: CHANGED_AFTER_SENT };
  const t = writeTrustBatch(db, { ids: [id], choice: "approve_conditions", conditions: asSentCondition(c.sent.to, sentLabel(c.sent.on)), actor_id: ctx.actor_id, batch_id: ctx.batch_id });
  const held = t.held[0]?.why;
  if (held) return { ok: true, message: `Added to the library, unreviewed: ${held}.`, content_item_id: id, held };
  return { ok: true, message: `Added to the library, approved as sent to ${c.sent.to}, ${sentLabel(c.sent.on)}.`, content_item_id: id, approved: true };
}

/**
 * A person's decision on one candidate: a batch of one, so it has Undo too. `text` and `title` are the words as they
 * edited them before accepting (for instance with the client's name taken out); by default the candidate's.
 */
export function decideCandidate(
  db: Db,
  input: { candidate_id: string; decision: InboxDecision; actor_id: string; text?: string; title?: string; /** D-380: the act's own way in, when the Inbox decides for an act on Ask. */ via?: "app" | "ask"; batch_id?: string; pressed?: boolean },
): (Extract<Decided, { ok: true }> & { batch_id: string }) | { ok: false; message: string } {
  const c = libraryInbox(db, { fresh: (raw) => raw.id === input.candidate_id }).open.find((x) => x.id === input.candidate_id);
  if (!c) return { ok: false, message: "That answer was already decided, or it is no longer approved." };
  const batch_id = input.batch_id ?? newBatchId();
  const r = db.transaction((tx) => writeDecision(txDb(tx), c, input.decision, { batch_id, actor_id: input.actor_id, via: input.via, text: input.text, title: input.title, pressed: input.pressed }));
  return r.ok ? { ...r, batch_id } : r;
}

/** A shipped piece a person took into an entry is now that entry's words, so its bid counts toward the entry's bids sent (D-152). */
function nowTheEntrys(db: Db, shipped_answer_id: string, content_item_id: string) {
  db.update(shipped_answers).set({ content_item_id, match: "same" }).where(eq(shipped_answers.shipped_answer_id, shipped_answer_id)).run();
}
