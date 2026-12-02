import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import type * as E from "@/lib/domain/enums";
import { latestResponses } from "@/lib/domain/latest-version";
import { answer_outcome_marks, debriefs, requirements, rfp_opportunities, workflow_events, zoho_rfp_records } from "@/lib/domain/schema";
import { recordEvent } from "@/lib/export/paths";
import { latestOutcome, type Result } from "@/lib/export/submission";
import { countedOutcomes, latestOutcomes, type CountedOutcome } from "./signals";
import { notPractice } from "@/lib/tour/practice-scope";
import { questionWords, sharedQuestions, similarity } from "./similar";
import { proseText } from "@/lib/text/rich";
import { isApprovedStatus } from "@/lib/review/approved";
import { nameRows } from "@/lib/extract/row-name";

export { outcomePrior, outcomeSignals, type OutcomeSignal } from "./signals";

/**
 * Nikki's post-mortem stage. An outcome on the record opens a debrief (what worked, what
 * to change, who won) and a mark per approved answer (reuse or rework). Both feed forward:
 * library ranking reads the marks and wins (`outcomeSignals`), and the decision package
 * reads past results with the same issuer and line of business (`trackRecord`).
 */

export type DebriefRow = typeof debriefs.$inferSelect;
export type MarkRow = typeof answer_outcome_marks.$inferSelect;
export type AnswerMark = (typeof E.ANSWER_OUTCOME_MARK)[number];

const correlation = (rfp_id: string) => `submission-${rfp_id}`;
const clean = (s: string | null | undefined) => s?.trim() || null;

export function latestDebrief(db: Db, rfp_id: string): DebriefRow | undefined {
  return db.select().from(debriefs).where(eq(debriefs.rfp_id, rfp_id)).orderBy(desc(debriefs.recorded_at)).get();
}

/**
 * D-194 3c. What the buyer awarded, as the notice or tabulation words it. Text with its unit in
 * words, not numbers: the shapes differ across ARM, healthcare and CX, and numbers can come once
 * there are enough records to see them.
 */
export interface AwardInput {
  award_value?: string | null;
  award_price?: string | null;
  award_bidders?: number | null;
}
export const AWARD_WORDS_MAX = 120;
export const BIDDERS_MAX = 99;
const AWARD_FIELDS = ["award_value", "award_price", "award_bidders"] as const;

/** The award as stored: trimmed words, a whole bidder count, or null for each part not given. */
function cleanAward(a: AwardInput): Result<{ award_value: string | null; award_price: string | null; award_bidders: number | null }> {
  const award_value = clean(a.award_value);
  const award_price = clean(a.award_price);
  if ((award_value?.length ?? 0) > AWARD_WORDS_MAX || (award_price?.length ?? 0) > AWARD_WORDS_MAX) return { ok: false, error: `Keep the award value and the price or fee under ${AWARD_WORDS_MAX} characters each.` };
  const b = a.award_bidders ?? null;
  if (b !== null && (!Number.isInteger(b) || b < 1 || b > BIDDERS_MAX)) return { ok: false, error: `Bidders is a whole number from 1 to ${BIDDERS_MAX}.` };
  return { ok: true, value: { award_value, award_price, award_bidders: b } };
}

/**
 * The read the award details came from: the latest pasted notice or notes whose award matches what
 * is being recorded in at least one part. Typed details have no source. Never taken from the input,
 * so the "From" line only ever names a read that happened.
 */
function awardSource(db: Db, rfp_id: string, award: { award_value: string | null; award_price: string | null; award_bidders: number | null }): string | null {
  if (!award.award_value && !award.award_price && award.award_bidders === null) return null;
  const e = db
    .select({ id: workflow_events.event_id, metadata: workflow_events.metadata })
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, rfp_id), eq(workflow_events.event_type, "outcome.notes_read")))
    .orderBy(desc(workflow_events.sequence))
    .get();
  const read = (e?.metadata as { proposal?: Partial<Record<(typeof AWARD_FIELDS)[number], string | number | null>> } | undefined)?.proposal;
  if (!e || !read) return null;
  return AWARD_FIELDS.some((k) => award[k] !== null && read[k] !== null && read[k] !== undefined && read[k] === award[k]) ? e.id : null;
}

export interface DebriefInput extends AwardInput {
  rfp_id: string;
  what_worked?: string | null;
  what_to_change?: string | null;
  awarded_to?: string | null;
  recorded_by: string;
}

/** A debrief says something: what worked, what to change, or what the buyer awarded. */
const DEBRIEF_EMPTY = "Write what worked, what to change, or the award.";
/** The award in one line, price first: "18% contingency · $1.2M over 3 years · 4 bidders". Null with none on record. */
export function awardLine(d: { award_value: string | null; award_price: string | null; award_bidders: number | null }): string | null {
  const parts = [d.award_price, d.award_value, d.award_bidders !== null ? `${d.award_bidders} ${d.award_bidders === 1 ? "bidder" : "bidders"}` : null].filter(Boolean);
  return parts.length ? parts.join(" · ") : null;
}

/** "awarded to Transworld at 18% contingency": who won and at what, as far as the debrief says. Null with neither. */
export function awardedPhrase(awarded_to: string | null, award_price: string | null): string | null {
  if (awarded_to) return `awarded to ${awarded_to}${award_price ? ` at ${award_price}` : ""}`;
  return award_price ? `awarded at ${award_price}` : null;
}

/** Why a debrief can't be recorded as given, or null: the same check the record and its preview make. */
export function debriefInputError(i: AwardInput & { what_worked?: string | null; what_to_change?: string | null; awarded_to?: string | null }): string | null {
  const award = cleanAward(i);
  if (!award.ok) return award.error;
  return saysSomething({ what_worked: clean(i.what_worked), what_to_change: clean(i.what_to_change), awarded_to: clean(i.awarded_to), ...award.value }) ? null : DEBRIEF_EMPTY;
}
const saysSomething = (d: { what_worked: string | null; what_to_change: string | null; awarded_to: string | null; award_value: string | null; award_price: string | null; award_bidders: number | null }) =>
  !!(d.what_worked || d.what_to_change || d.awarded_to || d.award_value || d.award_price || d.award_bidders !== null);

/**
 * A person's debrief. It hangs off the latest outcome when there is one; D-545: a debrief never waits for the outcome,
 * since the team may hold the lessons before the buyer says anything. Its event says which outcome it read, or none.
 */
export function recordDebrief(db: Db, input: DebriefInput): Result<DebriefRow> {
  const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, input.rfp_id)).get();
  if (!rfp) return { ok: false, error: "No such RFP." };
  if (!input.recorded_by.trim()) return { ok: false, error: "Name the person recording the debrief." };
  const outcome = latestOutcome(db, input.rfp_id) ?? null;
  const what_worked = clean(input.what_worked);
  const what_to_change = clean(input.what_to_change);
  const awarded_to = clean(input.awarded_to);
  const award = cleanAward(input);
  if (!award.ok) return award;
  if (!saysSomething({ what_worked, what_to_change, awarded_to, ...award.value })) return { ok: false, error: DEBRIEF_EMPTY };

  const row = db
    .insert(debriefs)
    .values({
      rfp_id: input.rfp_id,
      outcome_record_id: outcome?.outcome_record_id ?? null,
      what_worked,
      what_to_change,
      awarded_to,
      ...award.value,
      award_source_event_id: awardSource(db, input.rfp_id, award.value),
      recorded_by: input.recorded_by.trim(),
    })
    .returning()
    .get();
  recordEvent(db, {
    rfp_id: input.rfp_id,
    event_type: "outcome.debrief_recorded",
    actor_id: row.recorded_by,
    actor_type: "user",
    correlation_id: correlation(input.rfp_id),
    reason: what_to_change ?? what_worked,
    related_object_type: "debrief",
    related_object_id: row.debrief_id,
    metadata: {
      outcome_record_id: outcome?.outcome_record_id ?? null,
      final_outcome: outcome?.final_outcome ?? null,
      awarded_to: row.awarded_to,
      ...(saysAward(row) ? { award: { value: row.award_value, price: row.award_price, bidders: row.award_bidders, source_event_id: row.award_source_event_id } } : {}),
    },
  });
  return { ok: true, value: row };
}

/** Every debrief on the RFP, newest first. */
export function listDebriefs(db: Db, rfp_id: string): DebriefRow[] {
  return db.select().from(debriefs).where(eq(debriefs.rfp_id, rfp_id)).orderBy(desc(debriefs.recorded_at)).all();
}

const saysAward = (d: Pick<DebriefRow, "award_value" | "award_price" | "award_bidders">) => !!(d.award_value || d.award_price || d.award_bidders !== null);

const DEBRIEF_FIELDS = ["what_worked", "what_to_change", "awarded_to", "award_value", "award_price", "award_bidders"] as const;
type DebriefFields = Pick<DebriefRow, (typeof DEBRIEF_FIELDS)[number]>;

export interface DebriefEditInput extends AwardInput {
  rfp_id: string;
  debrief_id: string;
  what_worked?: string | null;
  what_to_change?: string | null;
  awarded_to?: string | null;
  actor_id: string;
}

/**
 * A debrief's words corrected in place. Who recorded it, and when, stay as they
 * were; the person who changed it and both sides of every changed field go on the event.
 */
export function editDebrief(db: Db, input: DebriefEditInput): Result<DebriefRow> {
  if (!input.actor_id.trim()) return { ok: false, error: "A person has to make this change." };
  const row = db.select().from(debriefs).where(eq(debriefs.debrief_id, input.debrief_id)).get();
  if (!row || row.rfp_id !== input.rfp_id) return { ok: false, error: "No such debrief on this RFP." };
  const award = cleanAward(input);
  if (!award.ok) return award;
  const next: DebriefFields = { what_worked: clean(input.what_worked), what_to_change: clean(input.what_to_change), awarded_to: clean(input.awarded_to), ...award.value };
  if (!saysSomething(next)) return { ok: false, error: DEBRIEF_EMPTY };
  const changed = DEBRIEF_FIELDS.filter((k) => (row[k] ?? null) !== next[k]);
  if (!changed.length) return { ok: false, error: "Nothing changed." };
  const before = Object.fromEntries(changed.map((k) => [k, row[k] ?? null]));
  const after = Object.fromEntries(changed.map((k) => [k, next[k]]));
  // A corrected award keeps the read it came from while it still matches that read in some part.
  const source = AWARD_FIELDS.some((k) => changed.includes(k)) ? (row.award_source_event_id && awardSource(db, input.rfp_id, award.value) === row.award_source_event_id ? row.award_source_event_id : null) : row.award_source_event_id;
  return db.transaction(() => {
    const value = db.update(debriefs).set({ ...next, award_source_event_id: source }).where(eq(debriefs.debrief_id, row.debrief_id)).returning().get();
    recordEvent(db, {
      rfp_id: input.rfp_id,
      event_type: "outcome.debrief_edited",
      actor_id: input.actor_id.trim(),
      actor_type: "user",
      correlation_id: correlation(input.rfp_id),
      related_object_type: "debrief",
      related_object_id: row.debrief_id,
      metadata: { fields: changed, before, after, recorded_by: row.recorded_by, recorded_at: row.recorded_at },
    });
    return { ok: true as const, value };
  });
}

export interface MarkInput {
  rfp_id: string;
  requirement_id: string;
  mark: AnswerMark;
  note?: string | null;
  marked_by: string;
}

/**
 * Marks the answer that shipped: the latest version, approved or not, since a bid can go out with answers
 * nobody approved in Signet (D-545). A note on what to rework helps, and is optional.
 */
export function markAnswer(db: Db, input: MarkInput): Result<MarkRow> {
  if (!input.marked_by.trim()) return { ok: false, error: "Name the person marking this answer." };
  const answer = latestResponses(db, input.rfp_id).get(input.requirement_id);
  if (!answer || !answer.response_text.trim()) return { ok: false, error: "This question has no answer to mark." };
  const note = clean(input.note);

  const row = db
    .insert(answer_outcome_marks)
    .values({
      rfp_id: input.rfp_id,
      requirement_id: input.requirement_id,
      response_item_id: answer.response_item_id,
      mark: input.mark,
      note,
      marked_by: input.marked_by.trim(),
    })
    .returning()
    .get();
  recordEvent(db, {
    rfp_id: input.rfp_id,
    event_type: "response_item.outcome_marked",
    actor_id: row.marked_by,
    actor_type: "user",
    correlation_id: correlation(input.rfp_id),
    reason: note,
    related_object_type: "response_item",
    related_object_id: answer.response_item_id,
    metadata: { requirement_id: input.requirement_id, mark: input.mark, version: answer.version, approved: isApprovedStatus(answer.status), source_content_item_ids: answer.source_content_item_ids },
  });
  return { ok: true, value: row };
}

/** The current mark per requirement: the latest row wins. */
export function currentMarks(db: Db, rfp_id: string): Map<string, MarkRow> {
  const marks = new Map<string, MarkRow>();
  for (const m of db.select().from(answer_outcome_marks).where(eq(answer_outcome_marks.rfp_id, rfp_id)).orderBy(asc(answer_outcome_marks.marked_at)).all()) {
    marks.set(m.requirement_id, m);
  }
  return marks;
}

export interface DebriefAnswer {
  requirement_id: string;
  label: string;
  question: string;
  response_item_id: string;
  version: number;
  excerpt: string;
  source_count: number;
  mark: MarkRow | null;
}

/** Every answer that shipped, approved or not, in question order, with its current mark. */
export function debriefAnswers(db: Db, rfp_id: string): DebriefAnswer[] {
  // D-545: the versions that shipped, approved or not.
  const shipped = latestResponses(db, rfp_id);
  const marks = currentMarks(db, rfp_id);
  const rows = db.select().from(requirements).where(eq(requirements.rfp_id, rfp_id)).orderBy(asc(requirements.ordinal), sql`rowid`).all();
  const names = nameRows(rows);
  return rows
    .flatMap((q) => {
      const a = shipped.get(q.requirement_id);
      if (!a) return [];
      const text = proseText(a.response_text).replace(/\s+/g, " ").trim();
      if (!text) return [];
      return [
        {
          requirement_id: q.requirement_id,
          label: names.get(q.requirement_id)!,
          question: q.requirement_text,
          response_item_id: a.response_item_id,
          version: a.version,
          excerpt: text.length > 220 ? `${text.slice(0, 217).trimEnd()}...` : text,
          source_count: a.source_content_item_ids.length,
          mark: marks.get(q.requirement_id) ?? null,
        },
      ];
    });
}

/** The one rule for which outcomes count lives beside the search prior that reads it (signals.ts). */
export { countedOutcomes, type CountedOutcome };

/** CRM columns that would name a sector, if the export carries one. The current export doesn't. */
const SECTOR_COLUMNS = ["Sector", "Industry", "Vertical", "Client Sector"];

export function sectorOf(row: Record<string, string> | null | undefined): string | null {
  for (const c of SECTOR_COLUMNS) {
    const v = row?.[c]?.trim();
    if (v && v !== "-") return v;
  }
  return null;
}

/** A past bid with a counted outcome: what it was, how it ended and what its debrief said. */
export interface CountedBid {
  rfp_id: string;
  rfp_name: string;
  issuer_name: string;
  entity: E.Entity | null;
  line_of_business: E.LineOfBusiness;
  rfx_type: E.RfxType | null;
  /** From the CRM's row, when the export names one (it doesn't yet). */
  sector: string | null;
  final_outcome: CountedOutcome;
  reason: string | null;
  what_to_change: string | null;
  what_worked: string | null;
  awarded_to: string | null;
  /** D-194 3c: the winning price or fee, and the whole award in one line, from the debrief. */
  award_price: string | null;
  award: string | null;
  /** When the outcome came (the CRM's submission date for an imported bid). Null when nobody said. */
  at: string | null;
  /** The bid came in from the CRM's RFP module (D-082). */
  from_crm: boolean;
}

/**
 * Every past bid with a counted outcome: the one source of past results for the similar bids
 * (`trackRecord`) and the radar's fit line (radar/history.ts). A few whole-table reads, so a
 * page loads it once and reads every row against it.
 */
export function countedBids(db: Db): CountedBid[] {
  const counted = countedOutcomes(db);
  if (!counted.size) return [];
  const ids = [...counted.keys()];
  const debrief = new Map<string, DebriefRow>();
  for (const d of db.select().from(debriefs).where(inArray(debriefs.rfp_id, ids)).orderBy(asc(debriefs.recorded_at)).all()) debrief.set(d.rfp_id, d);
  const crm = new Map(
    db
      .select({ rfp_id: zoho_rfp_records.rfp_id, at: zoho_rfp_records.submission_date, row: zoho_rfp_records.row })
      .from(zoho_rfp_records)
      .where(inArray(zoho_rfp_records.rfp_id, ids))
      .all()
      .map((z) => [z.rfp_id, z] as const),
  );
  return db
    .select()
    .from(rfp_opportunities)
    .where(inArray(rfp_opportunities.rfp_id, ids))
    .all()
    .map((r) => {
      const o = counted.get(r.rfp_id)!;
      const d = debrief.get(r.rfp_id);
      const z = crm.get(r.rfp_id);
      return {
        rfp_id: r.rfp_id,
        rfp_name: r.rfp_name,
        issuer_name: r.issuer_name,
        entity: r.entity,
        line_of_business: r.line_of_business,
        rfx_type: r.rfx_type,
        sector: sectorOf(z?.row),
        final_outcome: o.final_outcome,
        reason: o.outcome_reason,
        what_to_change: d?.what_to_change ?? null,
        what_worked: d?.what_worked ?? null,
        awarded_to: d?.awarded_to ?? null,
        award_price: d?.award_price ?? null,
        award: d ? awardLine(d) : null,
        at: o.confirmed_at ?? z?.at ?? null,
        from_crm: !!z,
      };
    });
}

export interface TrackRecordLine extends Omit<CountedBid, "entity" | "line_of_business" | "rfx_type" | "sector"> {
  same_issuer: boolean;
  same_line: boolean;
  /** The rest of what makes a bid similar (similar.ts). */
  same_entity: boolean;
  same_type: boolean;
  shared_questions: number;
  /** Approved answers on file for the bid: the answers it used. Zero for a bid known only from the CRM. */
  answers: number;
}

export interface Tally {
  won: number;
  lost: number;
}

export interface TrackRecord {
  issuer: Tally;
  line_of_business: Tally;
  /** Every similar bid with a counted outcome, the sample the headline counts. */
  all: Tally;
  /** The year of the earliest similar result, or null with none dated. */
  since: string | null;
  /** This RFP's questions, for "12 of its 84 questions". */
  questions: number;
  lines: TrackRecordLine[];
}

export const tally = (rows: Array<{ final_outcome: CountedOutcome }>): Tally => ({
  won: rows.filter((r) => r.final_outcome === "won").length,
  lost: rows.filter((r) => r.final_outcome === "lost").length,
});

const emptyRecord = (): TrackRecord => ({ issuer: tally([]), line_of_business: tally([]), all: tally([]), since: null, questions: 0, lines: [] });

/**
 * Past results like this RFP, this RFP excluded, closest first. Similar means the
 * same buyer, the same line of business, or enough of the same questions (outcomes/similar.ts);
 * the same entity and RFP type move a bid up. Only counted outcomes (`countedBids`), the same
 * past bids the radar reads. Bids imported from the CRM count like any other.
 */
export function trackRecord(db: Db, rfp_id: string, limit = 6): TrackRecord {
  const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  if (!rfp) return emptyRecord();
  const past = countedBids(db).filter((b) => b.rfp_id !== rfp_id);
  const asked = new Map<string, Set<string>[]>();
  for (const q of db
    .select({ rfp_id: requirements.rfp_id, text: requirements.normalized_requirement })
    .from(requirements)
    .where(and(inArray(requirements.rfp_id, [rfp_id, ...past.map((r) => r.rfp_id)]), eq(requirements.kind, "question")))
    .all()) {
    const list = asked.get(q.rfp_id) ?? [];
    list.push(questionWords(q.text));
    asked.set(q.rfp_id, list);
  }
  const mine = asked.get(rfp_id) ?? [];

  const scored = past.flatMap((b) => {
    const s = similarity(rfp, b, mine.length ? sharedQuestions(mine, asked.get(b.rfp_id) ?? []) : 0);
    if (!s.similar) return [];
    const line: TrackRecordLine = {
      rfp_id: b.rfp_id,
      rfp_name: b.rfp_name,
      issuer_name: b.issuer_name,
      final_outcome: b.final_outcome,
      reason: b.reason,
      what_to_change: b.what_to_change,
      what_worked: b.what_worked,
      awarded_to: b.awarded_to,
      award_price: b.award_price,
      award: b.award,
      at: b.at,
      from_crm: b.from_crm,
      same_issuer: s.same_buyer,
      same_line: s.same_line,
      same_entity: s.same_entity,
      same_type: s.same_type,
      shared_questions: s.shared_questions,
      answers: 0,
    };
    return [{ line, score: s.score }];
  });
  const lines = scored.sort((a, b) => b.score - a.score || (b.line.at ?? "").localeCompare(a.line.at ?? "")).map((x) => x.line);
  const shown = lines.slice(0, limit);
  for (const l of shown) l.answers = latestResponses(db, l.rfp_id, { approvedOnly: true }).size;
  const years = lines.map((l) => l.at?.slice(0, 4)).filter((y): y is string => !!y && /^\d{4}$/.test(y));
  return {
    issuer: tally(lines.filter((l) => l.same_issuer)),
    line_of_business: tally(lines.filter((l) => l.same_line)),
    all: tally(lines),
    since: years.length ? years.sort()[0] : null,
    questions: mine.length,
    lines: shown,
  };
}

/** Prompt text for AI-TASK-006. TSI's own records, so it sits in the trusted half. */
export function trackRecordSummary(t: TrackRecord, lineOfBusiness: string): string {
  if (t.lines.length === 0) return "No past outcome is on record for this issuer, this line of business or bids asking the same questions.";
  const count = (c: Tally) => `${c.won} won, ${c.lost} lost`;
  return [
    `Similar bids${t.since ? ` since ${t.since}` : ""}: ${count(t.all)}. Same issuer: ${count(t.issuer)}. Same line of business (${lineOfBusiness}): ${count(t.line_of_business)}.`,
    ...t.lines.map(
      (l) =>
        `- ${l.rfp_name} (${l.issuer_name}): ${l.final_outcome}${l.reason ? `. Why: ${l.reason}` : ""}${l.awarded_to ? `. Awarded to ${l.awarded_to}` : ""}${l.award ? `. Award: ${l.award}` : ""}${l.what_to_change ? `. Debrief, what to change: ${l.what_to_change}` : ""}`,
    ),
  ].join("\n");
}

export interface WinRate {
  /** Settled wins and losses only: the app and the CRM agree, or a person resolved the mismatch. */
  won: number;
  lost: number;
  /** A win or loss still waiting on the CRM, or with an open mismatch. Not in the rate yet. */
  unsettled: number;
  other: number;
  debriefed: number;
  /** won / (won + lost), or null before any settled bid. */
  rate: number | null;
}

/**
 * Portfolio-wide results from each RFP's latest outcome. The rate counts only settled outcomes
 * (`countedOutcomes`), the same rule similar bids and the radar use.
 * D-132: practice RFPs stay out (`latestOutcomes`).
 */
export function winRate(db: Db, keep?: (o: { rfp_id: string; confirmed_at: string | null }) => boolean): WinRate {
  const outcomes = [...latestOutcomes(db).values()].filter((o) => o.final_outcome && o.final_outcome !== "unknown" && (!keep || keep(o)));
  const counted = [...countedOutcomes(db).values()].filter((o) => !keep || keep(o));
  const won = counted.filter((o) => o.final_outcome === "won").length;
  const lost = counted.length - won;
  const decided = outcomes.filter((o) => o.final_outcome === "won" || o.final_outcome === "lost").length;
  // Insights' filter (D-327) counts the debriefs of the bids it keeps; with no filter, every debrief.
  const kept = new Set(outcomes.map((o) => o.rfp_id));
  const debriefed = new Set(db.select({ rfp_id: debriefs.rfp_id }).from(debriefs).where(notPractice(debriefs.rfp_id)).all().map((r) => r.rfp_id).filter((id) => !keep || kept.has(id))).size;
  return { won, lost, unsettled: decided - counted.length, other: outcomes.length - decided, debriefed, rate: won + lost > 0 ? won / (won + lost) : null };
}
