import { and, asc, desc, eq, inArray } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import type * as E from "@/lib/domain/enums";
import { latestResponses } from "@/lib/domain/latest-version";
import { answer_outcome_marks, debriefs, outcome_records, requirements, rfp_opportunities, workflow_events, zoho_rfp_records } from "@/lib/domain/schema";
import { recordEvent } from "@/lib/export/paths";
import { latestOutcome, type Result } from "@/lib/export/submission";
import { latestOutcomes } from "./signals";
import { notPractice } from "@/lib/tour/practice-scope";
import { questionWords, sharedQuestions, similarity } from "./similar";
import { proseText } from "@/lib/text/rich";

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

export interface DebriefInput {
  rfp_id: string;
  what_worked?: string | null;
  what_to_change?: string | null;
  awarded_to?: string | null;
  recorded_by: string;
}

/** A person's debrief. It hangs off the latest outcome, so the outcome comes first. */
export function recordDebrief(db: Db, input: DebriefInput): Result<DebriefRow> {
  const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, input.rfp_id)).get();
  if (!rfp) return { ok: false, error: "No such RFP." };
  if (!input.recorded_by.trim()) return { ok: false, error: "Name the person recording the debrief." };
  const outcome = latestOutcome(db, input.rfp_id);
  if (!outcome) return { ok: false, error: "Record the outcome first. The debrief is about that result." };
  const what_worked = clean(input.what_worked);
  const what_to_change = clean(input.what_to_change);
  if (!what_worked && !what_to_change) return { ok: false, error: "Write what worked, what to change, or both." };

  const row = db
    .insert(debriefs)
    .values({
      rfp_id: input.rfp_id,
      outcome_record_id: outcome.outcome_record_id,
      what_worked,
      what_to_change,
      awarded_to: clean(input.awarded_to),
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
    metadata: { outcome_record_id: outcome.outcome_record_id, final_outcome: outcome.final_outcome, awarded_to: row.awarded_to },
  });
  return { ok: true, value: row };
}

/** Every debrief on the RFP, newest first. */
export function listDebriefs(db: Db, rfp_id: string): DebriefRow[] {
  return db.select().from(debriefs).where(eq(debriefs.rfp_id, rfp_id)).orderBy(desc(debriefs.recorded_at)).all();
}

const DEBRIEF_FIELDS = ["what_worked", "what_to_change", "awarded_to"] as const;
type DebriefFields = Pick<DebriefRow, (typeof DEBRIEF_FIELDS)[number]>;

export interface DebriefEditInput {
  rfp_id: string;
  debrief_id: string;
  what_worked?: string | null;
  what_to_change?: string | null;
  awarded_to?: string | null;
  actor_id: string;
}

/**
 * Audit AE-2. A debrief's words corrected in place. Who recorded it, and when, stay as they
 * were; the person who changed it and both sides of every changed field go on the event.
 */
export function editDebrief(db: Db, input: DebriefEditInput): Result<DebriefRow> {
  if (!input.actor_id.trim()) return { ok: false, error: "A person has to make this change." };
  const row = db.select().from(debriefs).where(eq(debriefs.debrief_id, input.debrief_id)).get();
  if (!row || row.rfp_id !== input.rfp_id) return { ok: false, error: "No such debrief on this RFP." };
  const next: DebriefFields = { what_worked: clean(input.what_worked), what_to_change: clean(input.what_to_change), awarded_to: clean(input.awarded_to) };
  if (!next.what_worked && !next.what_to_change) return { ok: false, error: "Write what worked, what to change, or both." };
  const changed = DEBRIEF_FIELDS.filter((k) => (row[k] ?? null) !== next[k]);
  if (!changed.length) return { ok: false, error: "Nothing changed." };
  const before = Object.fromEntries(changed.map((k) => [k, row[k] ?? null]));
  const after = Object.fromEntries(changed.map((k) => [k, next[k]]));
  return db.transaction(() => {
    const value = db.update(debriefs).set(next).where(eq(debriefs.debrief_id, row.debrief_id)).returning().get();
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

/** Marks the answer that shipped: the latest version, when it is approved. Rework needs a reason. */
export function markAnswer(db: Db, input: MarkInput): Result<MarkRow> {
  if (!input.marked_by.trim()) return { ok: false, error: "Name the person marking this answer." };
  const answer = latestResponses(db, input.rfp_id, { approvedOnly: true }).get(input.requirement_id);
  if (!answer) return { ok: false, error: "Only an approved answer can be marked." };
  const note = clean(input.note);
  if (input.mark === "rework" && !note) return { ok: false, error: "Say what to rework, so the next writer knows." };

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
    metadata: { requirement_id: input.requirement_id, mark: input.mark, version: answer.version, source_content_item_ids: answer.source_content_item_ids },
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

/** Every approved answer in question order, with its current mark. */
export function debriefAnswers(db: Db, rfp_id: string): DebriefAnswer[] {
  const approved = latestResponses(db, rfp_id, { approvedOnly: true });
  const marks = currentMarks(db, rfp_id);
  return db
    .select()
    .from(requirements)
    .where(eq(requirements.rfp_id, rfp_id))
    .orderBy(asc(requirements.ordinal))
    .all()
    .flatMap((q) => {
      const a = approved.get(q.requirement_id);
      if (!a) return [];
      const text = proseText(a.response_text).replace(/\s+/g, " ").trim();
      return [
        {
          requirement_id: q.requirement_id,
          label: q.source_label ?? `#${q.ordinal + 1}`,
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

// ---------------------------------------------------------------- feeding forward

/** A counted outcome is a win or a loss; nothing else says how a bid like this went. */
export type CountedOutcome = "won" | "lost";

type OutcomeRow = typeof outcome_records.$inferSelect;
type CountedRow = OutcomeRow & { final_outcome: CountedOutcome };

/**
 * The one rule for which outcomes count wherever the app says how past bids went: the
 * decision package's similar bids, the plan's win themes and the radar's fit line (D-108,
 * D-109). Reconciled means both sides agree: the app's outcome and Zoho's disposition matched
 * (or the Zoho import wrote it, which is Zoho's own record), or a person resolved the mismatch
 * (AGENTS.md rule 12). An outcome still waiting on Zoho, or an open mismatch, doesn't count.
 * Of those, only a win or a loss counts.
 */
export function countedOutcomes(db: Db): Map<string, CountedRow> {
  const latest = latestOutcomes(db);
  const mismatched = [...latest.values()].filter((o) => o.reconciliation_status === "mismatch").map((o) => o.outcome_record_id);
  const resolved = new Set(
    mismatched.length
      ? db
          .select({ id: workflow_events.related_object_id, metadata: workflow_events.metadata })
          .from(workflow_events)
          .where(and(eq(workflow_events.event_type, "outcome.recorded"), inArray(workflow_events.related_object_id, mismatched)))
          .all()
          .filter((e) => (e.metadata as Record<string, unknown> | null)?.resolution === "mismatch_resolved")
          .map((e) => e.id)
      : [],
  );
  const counted = new Map<string, CountedRow>();
  for (const [rfp_id, o] of latest) {
    const agreed = o.reconciliation_status === "aligned" || (o.reconciliation_status === "mismatch" && resolved.has(o.outcome_record_id));
    if (agreed && (o.final_outcome === "won" || o.final_outcome === "lost")) counted.set(rfp_id, o as CountedRow);
  }
  return counted;
}

/** Zoho columns that would name a sector, if the export carries one. The current export doesn't. */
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
  /** From Zoho's row, when the export names one (it doesn't yet). */
  sector: string | null;
  final_outcome: CountedOutcome;
  reason: string | null;
  what_to_change: string | null;
  what_worked: string | null;
  awarded_to: string | null;
  /** When the outcome came (Zoho's submission date for an imported bid). Null when nobody said. */
  at: string | null;
  /** The bid came in from Zoho's RFP module (D-082). */
  from_zoho: boolean;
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
  const zoho = new Map(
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
      const z = zoho.get(r.rfp_id);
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
        at: o.confirmed_at ?? z?.at ?? null,
        from_zoho: !!z,
      };
    });
}

export interface TrackRecordLine extends Omit<CountedBid, "entity" | "line_of_business" | "rfx_type" | "sector"> {
  same_issuer: boolean;
  same_line: boolean;
  /** AI plan 6.1: the rest of what makes a bid similar (similar.ts). */
  same_entity: boolean;
  same_type: boolean;
  shared_questions: number;
  /** Approved answers on file for the bid: the answers it used. Zero for a bid known only from Zoho. */
  answers: number;
}

export interface Tally {
  won: number;
  lost: number;
}

export interface TrackRecord {
  issuer: Tally;
  line_of_business: Tally;
  /** AI plan 6.1: every similar bid with a counted outcome, the sample the headline counts. */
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
 * Past results like this RFP, this RFP excluded, closest first. AI plan 6.1: similar means the
 * same buyer, the same line of business, or enough of the same questions (outcomes/similar.ts);
 * the same entity and RFP type move a bid up. Only counted outcomes (`countedBids`), the same
 * past bids the radar reads. Bids imported from Zoho count like any other.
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
      at: b.at,
      from_zoho: b.from_zoho,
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
        `- ${l.rfp_name} (${l.issuer_name}): ${l.final_outcome}${l.reason ? `. Why: ${l.reason}` : ""}${l.awarded_to ? `. Awarded to ${l.awarded_to}` : ""}${l.what_to_change ? `. Debrief, what to change: ${l.what_to_change}` : ""}`,
    ),
  ].join("\n");
}

export interface WinRate {
  won: number;
  lost: number;
  other: number;
  debriefed: number;
  /** won / (won + lost), or null before any decided bid. */
  rate: number | null;
}

/** Portfolio-wide results from each RFP's latest outcome. D-132: practice RFPs stay out (`latestOutcomes`). */
export function winRate(db: Db): WinRate {
  const outcomes = [...latestOutcomes(db).values()].filter((o) => o.final_outcome && o.final_outcome !== "unknown");
  const won = outcomes.filter((o) => o.final_outcome === "won").length;
  const lost = outcomes.filter((o) => o.final_outcome === "lost").length;
  const debriefed = new Set(db.select({ rfp_id: debriefs.rfp_id }).from(debriefs).where(notPractice(debriefs.rfp_id)).all().map((r) => r.rfp_id)).size;
  return { won, lost, other: outcomes.length - won - lost, debriefed, rate: won + lost > 0 ? won / (won + lost) : null };
}
