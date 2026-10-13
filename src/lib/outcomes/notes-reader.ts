import { and, desc, eq, gt } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { answer_outcome_marks, debriefs, outcome_records, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import type { AiGateway, JudgeQuestion } from "@/lib/ai-gateway/contracts";
import { advisory, readChoice } from "@/lib/ai-gateway/judge-read";
import { policy } from "@/config/policy";
import { outcomeNotesReaderTask } from "@/lib/ai-gateway/tasks/outcome-notes-reader";
import { recordEvent } from "@/lib/export/paths";
import { LOSS_THEME_LABEL, LOSS_THEME_ORDER } from "./loss-themes";
import type { LossTheme } from "./lessons";
import { AWARD_WORDS_MAX, BIDDERS_MAX, debriefAnswers } from "./outcomes";

/**
 * D-118 (AI gaps item 7). The award or regret notice arrives by mail and the debrief call's notes
 * sit in someone's notebook; both used to be retyped into Debrief, or not at all, so few outcomes
 * carried a winner, a reason or a mark. A person pastes either into Debrief, one fast call reads
 * it, and the outcome form, the debrief form and the answers' marks open filled in. Nothing is
 * recorded until the person records it, and the CRM check (BR-010) still decides what counts.
 *
 * Jev audit step 9. The result itself (won, lost, cancelled, no decision) is Jev's read of the
 * text when Jev is sure, asked beside the written read; the written read still fills everything
 * else. Checked live on 8 notices and notes: every stated result read right at 0.92 to 1.00,
 * including "not awarded" and a debrief note naming only the winner.
 */

const RESULTS = {
  won: "TSI was awarded the contract or selected",
  lost: "another firm was selected, or TSI was not selected",
  cancelled: "the buyer cancelled the solicitation",
  no_decision: "the text says the buyer has not decided yet, or made no award",
  unknown: "the text does not say what happened",
} as const;
export const RESULT_QUESTION: JudgeQuestion = { kind: "choice", id: "result", question: "What result for TSI's proposal does this text state?", options: Object.keys(RESULTS), descriptions: RESULTS };

/** Jev's read of the result, when at or above the line. `unknown` is a read too: the text states none. */
async function readResult(gateway: Pick<AiGateway, "judge">, rfp_name: string, text: string, opts: { rfp_id: string; correlation_id: string }) {
  const result = await advisory(() => gateway.judge({ rfp: rfp_name, text }, [RESULT_QUESTION], { ...opts, cache: true, feature: "outcome_result" }));
  const pick = result ? readChoice(result, "result") : null;
  return pick && pick.choice in RESULTS ? { result: pick.choice as keyof typeof RESULTS, probability: pick.probability, calibrated: result!.calibrated } : null;
}

export const NOTES_MIN = 20;
export const NOTES_MAX = 20_000;

export interface NotesProposal {
  kind: "award_notice" | "regret_notice" | "debrief_notes" | "other";
  final_outcome: "won" | "lost" | "cancelled" | "no_decision" | null;
  awarded_to: string | null;
  loss_themes: LossTheme[];
  outcome_reason: string;
  client_feedback: string;
  what_worked: string;
  what_to_change: string;
  marks: Array<{ requirement_id: string; mark: "reuse" | "rework"; note: string }>;
  /** D-194 3c. Absent on reads made before the award was read. */
  award_value?: string | null;
  award_price?: string | null;
  award_bidders?: number | null;
  read_at: string;
}

export type ReadNotesResult = { ok: true; proposal: NotesProposal; cost_usd: number } | { ok: false; error: string };

const clip = (s: string | null | undefined, n: number) => {
  const t = (s ?? "").trim();
  return t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t;
};
const squash = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();
const figures = (s: string) => s.match(/\d[\d,.]*/g)?.map((f) => f.replace(/[,.]+$/, "").replace(/,/g, "")) ?? [];
/** The words, clipped, when every figure in them is a figure in the text; null otherwise or when empty. */
function inText(words: string | null | undefined, text: string): string | null {
  const w = clip(words, AWARD_WORDS_MAX);
  if (!w) return null;
  const said = new Set(figures(text));
  const own = figures(w);
  return own.length && own.every((f) => said.has(f)) ? w : null;
}

/** One read of a notice or the debrief notes. Records that it was read and what it proposed. */
export async function readOutcomeNotes(db: Db, gateway: AiGateway, input: { rfp_id: string; text: string; actor_id: string; correlation_id: string }): Promise<ReadNotesResult> {
  const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, input.rfp_id)).get();
  if (!rfp) return { ok: false, error: "No such RFP." };
  const text = input.text.trim();
  if (text.length < NOTES_MIN) return { ok: false, error: "Paste the notice or the notes first." };
  if (text.length > NOTES_MAX) return { ok: false, error: `That's more than ${NOTES_MAX.toLocaleString("en-US")} characters. Paste the notice or the part of the notes about the result.` };

  const answers = debriefAnswers(db, input.rfp_id);
  const jev = readResult(gateway, rfp.rfp_name, text, { rfp_id: input.rfp_id, correlation_id: input.correlation_id });
  const run = await gateway.generate(
    outcomeNotesReaderTask,
    {
      rfp_name: rfp.rfp_name,
      issuer_name: rfp.issuer_name,
      text: { source_object_type: "outcome_notes", source_object_id: "pasted", text },
      answers: answers.slice(0, 80).map((a) => ({ requirement_id: a.requirement_id, label: a.label, question: clip(a.question, 160) })),
      loss_themes: LOSS_THEME_ORDER.map((key) => ({ key, label: LOSS_THEME_LABEL[key] })),
    },
    { rfp_id: input.rfp_id, correlation_id: input.correlation_id },
  );
  const cost_usd = run.usage.cost_usd ?? 0;
  const out = run.output;
  if (out.status !== "ok" || !out.result) return { ok: false, error: out.failure?.summary ?? "The notes couldn't be read. Fill the forms in by hand." };

  const read = await jev;
  const proposal = keepProposal(out.result, text, new Set(answers.map((a) => a.requirement_id)), read);
  recordEvent(db, {
    rfp_id: input.rfp_id,
    event_type: "outcome.notes_read",
    actor_id: input.actor_id,
    actor_type: "user",
    correlation_id: input.correlation_id,
    reason: null,
    related_object_type: "rfp_opportunity",
    related_object_id: input.rfp_id,
    // The proposal, not the pasted text: the notes may hold what shouldn't sit on the event log.
    metadata: { proposal, ai_run_id: run.ai_run_id, chars: text.length, jev_result: read },
  });
  return { ok: true, proposal, cost_usd };
}

type Raw = (typeof outcomeNotesReaderTask)["outputSchema"]["_output"]["result"] & object;

/** What the app keeps of a read: a winner the text names, known themes, answers on this RFP, clipped words. */
export function keepProposal(
  raw: NonNullable<Raw>,
  text: string,
  answerIds: ReadonlySet<string>,
  jev: { result: keyof typeof RESULTS; probability: number } | null = null,
): NotesProposal {
  const haystack = squash(text);
  const awarded = clip(raw.awarded_to, 120).replace(/[.,;:]+$/, "");
  const result = jev && jev.probability >= policy.decision.outcome_read_accept.value ? jev.result : raw.final_outcome;
  const final_outcome = result === "unknown" ? null : result;
  const themes = final_outcome === "won" ? [] : LOSS_THEME_ORDER.filter((t) => raw.loss_themes.includes(t));
  const seen = new Set<string>();
  const marks = raw.answer_marks
    .filter((m) => answerIds.has(m.requirement_id) && !seen.has(m.requirement_id) && seen.add(m.requirement_id))
    .map((m) => ({ requirement_id: m.requirement_id, mark: m.mark, note: clip(m.note, 400) }));
  return {
    kind: raw.kind,
    final_outcome,
    awarded_to: awarded && haystack.includes(squash(awarded)) ? awarded : null,
    loss_themes: themes,
    outcome_reason: clip(raw.outcome_reason, 600),
    client_feedback: clip(raw.client_feedback, 1_200),
    what_worked: clip(raw.what_worked, 1_200),
    what_to_change: clip(raw.what_to_change, 1_200),
    marks,
    // An award value or price is kept only when its figures are in the text: a suggestion a person checks, never a guess.
    award_value: inText(raw.award_value, text),
    award_price: inText(raw.award_price, text),
    award_bidders: Number.isInteger(raw.award_bidders) && raw.award_bidders! >= 1 && raw.award_bidders! <= BIDDERS_MAX ? raw.award_bidders : null,
    read_at: new Date().toISOString(),
  };
}

export const hasAward = (p: Pick<NotesProposal, "award_value" | "award_price" | "award_bidders">) => !!(p.award_value || p.award_price || p.award_bidders);

/** What a read was, in the words "Filled from the pasted …" and the "From" line use. */
export const READ_KIND_WORDS: Record<NotesProposal["kind"], string> = { award_notice: "award notice", regret_notice: "regret notice", debrief_notes: "debrief notes", other: "text" };

/** A read the award came from, for the "From" line: what it was, when, and the event the evidence panel opens. */
export interface AwardRead {
  event_id: string;
  sequence: number;
  at: string;
  kind: string;
}

export function awardRead(db: Db, event_id: string | null): AwardRead | null {
  if (!event_id) return null;
  const e = db.select().from(workflow_events).where(eq(workflow_events.event_id, event_id)).get();
  const kind = (e?.metadata as { proposal?: NotesProposal } | undefined)?.proposal?.kind;
  return e && kind ? { event_id: e.event_id, sequence: e.sequence, at: e.event_at, kind: READ_KIND_WORDS[kind] ?? "text" } : null;
}

export interface PendingNotes {
  proposal: NotesProposal;
  /** The read itself, for the award's "From" line. */
  read: AwardRead;
  /** The outcome form still has nothing on record since the read. */
  outcome: boolean;
  /** No debrief recorded since the read. */
  debrief: boolean;
  /** Proposed marks for answers still unmarked since the read. */
  marks: Map<string, { mark: "reuse" | "rework"; note: string }>;
}

/** The latest read, for the parts nobody has recorded since. Null when it's all been used or there's none. */
export function pendingNotes(db: Db, rfp_id: string): PendingNotes | null {
  const ev = db
    .select({ id: workflow_events.event_id, sequence: workflow_events.sequence, at: workflow_events.event_at, metadata: workflow_events.metadata })
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, rfp_id), eq(workflow_events.event_type, "outcome.notes_read")))
    .orderBy(desc(workflow_events.sequence))
    .get();
  const proposal = (ev?.metadata as { proposal?: NotesProposal } | undefined)?.proposal;
  if (!ev || !proposal) return null;
  const outcome = !!proposal.final_outcome && !db.select({ id: outcome_records.outcome_record_id }).from(outcome_records).where(and(eq(outcome_records.rfp_id, rfp_id), gt(outcome_records.confirmed_at, ev.at))).get();
  const debrief = !!(proposal.what_worked || proposal.what_to_change || hasAward(proposal)) && !db.select({ id: debriefs.debrief_id }).from(debriefs).where(and(eq(debriefs.rfp_id, rfp_id), gt(debriefs.recorded_at, ev.at))).get();
  const markedSince = new Set(
    db.select({ id: answer_outcome_marks.requirement_id }).from(answer_outcome_marks).where(and(eq(answer_outcome_marks.rfp_id, rfp_id), gt(answer_outcome_marks.marked_at, ev.at))).all().map((r) => r.id),
  );
  const marks = new Map(proposal.marks.filter((m) => !markedSince.has(m.requirement_id)).map((m) => [m.requirement_id, { mark: m.mark, note: m.note }] as const));
  const read = { event_id: ev.id, sequence: ev.sequence, at: ev.at, kind: READ_KIND_WORDS[proposal.kind] ?? "text" };
  return outcome || debrief || marks.size ? { proposal, read, outcome, debrief, marks } : null;
}
