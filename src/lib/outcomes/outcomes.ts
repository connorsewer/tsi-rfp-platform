import { asc, desc, eq, ne } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import type * as E from "@/lib/domain/enums";
import { latestResponses } from "@/lib/domain/latest-version";
import { answer_outcome_marks, debriefs, requirements, rfp_opportunities } from "@/lib/domain/schema";
import { recordEvent } from "@/lib/export/paths";
import { latestOutcome, type Result } from "@/lib/export/submission";
import { latestOutcomes } from "./signals";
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

type Outcome = (typeof E.FINAL_OUTCOME)[number];

export interface TrackRecordLine {
  rfp_id: string;
  rfp_name: string;
  issuer_name: string;
  final_outcome: Outcome;
  same_issuer: boolean;
  same_line: boolean;
  reason: string | null;
  what_to_change: string | null;
  awarded_to: string | null;
}

export interface TrackRecord {
  issuer: { won: number; lost: number; other: number };
  line_of_business: { won: number; lost: number; other: number };
  lines: TrackRecordLine[];
}

const tally = (rows: TrackRecordLine[]) => ({
  won: rows.filter((r) => r.final_outcome === "won").length,
  lost: rows.filter((r) => r.final_outcome === "lost").length,
  other: rows.filter((r) => r.final_outcome !== "won" && r.final_outcome !== "lost").length,
});

/** Past results with the same issuer or in the same line of business, this RFP excluded. */
export function trackRecord(db: Db, rfp_id: string, limit = 6): TrackRecord {
  const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  if (!rfp) return { issuer: tally([]), line_of_business: tally([]), lines: [] };
  const outcomes = latestOutcomes(db);
  const issuer = rfp.issuer_name.trim().toLowerCase();
  const lines = db
    .select()
    .from(rfp_opportunities)
    .where(ne(rfp_opportunities.rfp_id, rfp_id))
    .all()
    .flatMap((r) => {
      const o = outcomes.get(r.rfp_id);
      if (!o?.final_outcome || o.final_outcome === "unknown") return [];
      const same_issuer = r.issuer_name.trim().toLowerCase() === issuer;
      const same_line = r.line_of_business === rfp.line_of_business;
      if (!same_issuer && !same_line) return [];
      const d = latestDebrief(db, r.rfp_id);
      const line: TrackRecordLine & { at: string } = {
        rfp_id: r.rfp_id,
        rfp_name: r.rfp_name,
        issuer_name: r.issuer_name,
        final_outcome: o.final_outcome,
        same_issuer,
        same_line,
        reason: o.outcome_reason,
        what_to_change: d?.what_to_change ?? null,
        awarded_to: d?.awarded_to ?? null,
        at: o.confirmed_at ?? "",
      };
      return [line];
    })
    .sort((a, b) => Number(b.same_issuer) - Number(a.same_issuer) || b.at.localeCompare(a.at))
    .map(({ at, ...line }) => (void at, line));
  return {
    issuer: tally(lines.filter((l) => l.same_issuer)),
    line_of_business: tally(lines.filter((l) => l.same_line)),
    lines: lines.slice(0, limit),
  };
}

/** Prompt text for AI-TASK-006. TSI's own records, so it sits in the trusted half. */
export function trackRecordSummary(t: TrackRecord, lineOfBusiness: string): string {
  if (t.lines.length === 0) return "No past outcome is on record for this issuer or this line of business.";
  const count = (c: { won: number; lost: number; other: number }) => `${c.won} won, ${c.lost} lost, ${c.other} other`;
  return [
    `Same issuer: ${count(t.issuer)}. Same line of business (${lineOfBusiness}): ${count(t.line_of_business)}.`,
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

/** Portfolio-wide results from each RFP's latest outcome. */
export function winRate(db: Db): WinRate {
  const outcomes = [...latestOutcomes(db).values()].filter((o) => o.final_outcome && o.final_outcome !== "unknown");
  const won = outcomes.filter((o) => o.final_outcome === "won").length;
  const lost = outcomes.filter((o) => o.final_outcome === "lost").length;
  const debriefed = new Set(db.select({ rfp_id: debriefs.rfp_id }).from(debriefs).all().map((r) => r.rfp_id)).size;
  return { won, lost, other: outcomes.length - won - lost, debriefed, rate: won + lost > 0 ? won / (won + lost) : null };
}
