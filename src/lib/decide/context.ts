import { dayInZone, timeInZone, zoneOr } from "@/lib/time/zone";
import { and, desc, eq, sql } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import type { UntrustedText } from "@/lib/ai-gateway/contracts";
import {
  extracted_fields,
  requirement_gates,
  requirements,
  rfp_opportunities,
  triage_decision_packages,
  workflow_events,
} from "@/lib/domain/schema";
import * as E from "@/lib/domain/enums";
import { recordEvent } from "@/lib/domain/events";
import { label } from "@/lib/rfp/labels";
import { rfpIs } from "@/lib/rfp/state-words";
import { stageLabel, stageOfState } from "@/lib/rfp/stages";
import { stageWord } from "@/lib/rfp/state-words";
import { canMove, fromCrm, lastStageMove, type MoveName, type StageEvent } from "@/lib/rfp/moves";

/**
 * Shared plumbing for the decide module: read the RFP, guard its state, move it,
 * and write an event. Five files need the same three lines, so they live once.
 *
 * Conventions come from `src/lib/intake/` and `src/lib/extract/`: events are
 * inserted directly (there is no events helper in domain/), `actor_id` is
 * `first.last` for a person and `<module>.<function>` for the system, and a
 * lifecycle move writes `rfp.state_changed`, or the press's own event when it has one (D-437).
 */

export type RfpRow = typeof rfp_opportunities.$inferSelect;
export type DecisionPackageRow = typeof triage_decision_packages.$inferSelect;

export function loadRfp(db: Db, rfp_id: string): RfpRow {
  const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  if (!rfp) throw new Error(`No such RFP: ${rfp_id}`);
  return rfp;
}

/** A step within a stage, as its label reads mid-sentence ("decision pending"). */
const step = (state: string) => label(state).toLowerCase();

/** Reads the state machine out loud when it refuses. The message reaches the UI. */
export function requireState(rfp: RfpRow, allowed: readonly E.RfpLifecycleState[], what: string): void {
  if (allowed.includes(rfp.lifecycle_state)) return;
  // The stage bar's words, never the lifecycle value ("runs from Plan & assign. This RFP is closed (lost).").
  // Within the stage it runs in, the stage can't tell the steps apart, so the steps are named by their labels.
  const stages = [...new Set(allowed.map((s) => stageLabel(stageOfState(s))))];
  const within = stages.length === 1 && rfpIs(rfp.lifecycle_state) === `in ${stages[0]}`;
  const reads = within ? allowed.map(step).join(" or ") : stages.join(" or ");
  throw new Error(`${what} runs from ${reads}. This RFP is ${within ? step(rfp.lifecycle_state) : rfpIs(rfp.lifecycle_state)}.`);
}

export interface EmitInput {
  rfp_id: string;
  correlation_id: string;
  event_type: E.WorkflowEventType;
  actor_id: string;
  actor_type?: (typeof E.ACTOR_TYPE)[number];
  previous_state?: string | null;
  new_state?: string | null;
  reason?: string | null;
  related_object_type?: string | null;
  related_object_id?: string | null;
  metadata?: Record<string, unknown>;
}

/** Append-only (AGENTS.md rule 7). Nothing in this module updates or deletes one. */
export function emit(db: Db, input: EmitInput): void {
  recordEvent(db, {
    correlation_id: input.correlation_id,
    rfp_id: input.rfp_id,
    event_type: input.event_type,
    previous_state: input.previous_state ?? null,
    new_state: input.new_state ?? null,
    actor_type: input.actor_type ?? "system",
    actor_id: input.actor_id,
    reason: input.reason ?? null,
    related_object_type: input.related_object_type ?? null,
    related_object_id: input.related_object_id ?? null,
    metadata: input.metadata ?? {},
  });
}

export interface TransitionInput {
  rfp_id: string;
  from: E.RfpLifecycleState;
  to: E.RfpLifecycleState;
  correlation_id: string;
  actor_id: string;
  actor_type?: (typeof E.ACTOR_TYPE)[number];
  reason: string | null;
  metadata?: Record<string, unknown>;
  /** Written in the same statement as the state, e.g. next_action for the command center. */
  patch?: Partial<typeof rfp_opportunities.$inferInsert>;
  /** D-437: the caller's own move on the list of moves (rfp/moves.ts). Only that move's stages are allowed. */
  move: MoveName;
  /**
   * D-437: one press, one Activity line. A press with its own event (final QA started, authorized, receipt,
   * outcome) names it here, and that event carries the stage before and after in place of `rfp.state_changed`.
   */
  event?: { event_type: Exclude<StageEvent, "rfp.state_changed">; related_object_type: string; related_object_id: string };
}

/** D-437: a stage move the list of moves or the compare-and-set refused. Its message is the person's sentence. */
export class MoveRefused extends Error {}

/** "This RFP is in Review now, not in Draft." The steps inside one stage read by their own labels. */
function nowNot(now: string, was: string): string {
  const [is, wasIs] = rfpIs(now) === rfpIs(was) ? [step(now), step(was)] : [rfpIs(now), rfpIs(was)];
  return `This RFP is ${is} now, not ${wasIs}.`;
}

/** Who made the last stage move on record: the CRM, or someone in the app. */
function lastMoveByCrm(db: Db, rfp_id: string): boolean {
  const last = lastStageMove(db, rfp_id);
  return !!last && fromCrm(last);
}

/**
 * One lifecycle move: the row, then its event, on the caller's transaction (a refusal throws, so the
 * caller's own rows roll back with it). The move has to be on the list of moves (rfp/moves.ts), and the
 * update only lands if the RFP is still in `from`, so a second tab that read the same state loses
 * cleanly instead of writing a duplicate move. This is the only writer of `lifecycle_state`.
 */
export function transition(db: Db, input: TransitionInput): void {
  if (!canMove(input.from, input.to, input.move)) {
    const target = stageWord(input.to) === stageWord(input.from) ? step(input.to) : stageWord(input.to);
    throw new MoveRefused(`This RFP is ${rfpIs(input.from)}, so it cannot move to ${target} from here. Ask a super admin.`);
  }
  const { changes } = db
    .update(rfp_opportunities)
    .set({ ...input.patch, lifecycle_state: input.to, updated_at: new Date().toISOString() })
    .where(and(eq(rfp_opportunities.rfp_id, input.rfp_id), eq(rfp_opportunities.lifecycle_state, input.from)))
    .run();
  if (changes === 0) {
    const now = loadRfp(db, input.rfp_id).lifecycle_state;
    throw new MoveRefused(`${nowNot(now, input.from)} ${lastMoveByCrm(db, input.rfp_id) ? "The CRM moved it." : "Someone else moved it."} Open the RFP again to see where it is now.`);
  }
  emit(db, {
    rfp_id: input.rfp_id,
    correlation_id: input.correlation_id,
    event_type: input.event?.event_type ?? "rfp.state_changed",
    actor_id: input.actor_id,
    actor_type: input.actor_type ?? "system",
    previous_state: input.from,
    new_state: input.to,
    reason: input.reason,
    related_object_type: input.event?.related_object_type ?? "rfp_opportunity",
    related_object_id: input.event?.related_object_id ?? input.rfp_id,
    metadata: input.metadata ?? {},
  });
}

export interface RequirementCounts {
  total: number;
  by_kind: Record<string, number>;
  by_category: Record<string, number>;
  by_mandatory_level: Record<string, number>;
}

export interface GateLine {
  gate_id: string;
  source_reference_ids: string[];
  gate_category: string;
  system_classification: string;
  system_rationale: string;
  final_disposition: string;
  requirement_text: string;
  decided_by: string | null;
  decision_notes: string | null;
}

export interface FieldLine {
  field_name: string;
  source_reference_ids: string[];
  /** The human value when someone confirmed one, otherwise what the model read. */
  value: string | null;
  status: string;
  confidence: number;
  confirmed_by: string | null;
}

export interface DecisionInputs {
  rfp: RfpRow;
  fields: FieldLine[];
  counts: RequirementCounts;
  gates: GateLine[];
  days_remaining: number | null;
  /** Extraction has to have run. Otherwise there is nothing to decide on. */
  ready: boolean;
  not_ready_reason: string | null;
  /** Every source reference behind the fields and gates, for the provenance envelope. */
  source_reference_ids: string[];
}

/** D-259: a date confirmed as an exact instant ("…Z") reads to the model as the RFP's wall time, as the read gave it. */
function onRfpClock(value: string | null, zone: string | null): string | null {
  if (!value || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?Z$/.test(value)) return value;
  const at = new Date(value);
  return Number.isNaN(at.getTime()) ? value : `${dayInZone(at, zoneOr(zone))}T${timeInZone(at, zoneOr(zone))}`;
}

/**
 * The decide module's input, all of it from the extract module's tables.
 * A confirmed field beats the model's read (`human_value` wins), which is the
 * whole point of the confirm step.
 */
export function decisionInputs(db: Db, rfp_id: string, now = new Date()): DecisionInputs {
  const rfp = loadRfp(db, rfp_id);

  const fields: FieldLine[] = db
    .select()
    .from(extracted_fields)
    .where(eq(extracted_fields.rfp_id, rfp_id))
    .all()
    .map((f) => ({
      field_name: f.field_name,
      source_reference_ids: f.source_reference_ids as string[],
      value: onRfpClock(f.human_value ?? f.normalized_value ?? f.extracted_value, rfp.submission_timezone),
      status: f.confirmed_at ? "confirmed" : f.status,
      confidence: f.confidence,
      confirmed_by: f.confirmed_by,
    }));

  // A question a person removed (src/lib/extract/edit.ts) isn't part of what the RFP asks.
  const allReqs = db.select().from(requirements).where(eq(requirements.rfp_id, rfp_id)).all();
  const reqRows = allReqs.filter((r) => r.status !== "not_applicable");
  const removed = new Set(allReqs.filter((r) => r.status === "not_applicable").map((r) => r.requirement_id));
  const counts: RequirementCounts = { total: reqRows.length, by_kind: {}, by_category: {}, by_mandatory_level: {} };
  for (const r of reqRows) {
    counts.by_kind[r.kind] = (counts.by_kind[r.kind] ?? 0) + 1;
    counts.by_category[r.category] = (counts.by_category[r.category] ?? 0) + 1;
    counts.by_mandatory_level[r.mandatory_level] = (counts.by_mandatory_level[r.mandatory_level] ?? 0) + 1;
  }

  const reqText = new Map(reqRows.map((r) => [r.requirement_id, r.requirement_text] as const));
  const gates: GateLine[] = db
    .select()
    .from(requirement_gates)
    .where(eq(requirement_gates.rfp_id, rfp_id))
    .all()
    .filter((g) => !removed.has(g.requirement_id))
    .map((g) => ({
      gate_id: g.gate_id,
      source_reference_ids: g.source_reference_ids as string[],
      gate_category: g.gate_category,
      system_classification: g.system_classification,
      system_rationale: g.system_rationale,
      final_disposition: g.final_disposition,
      requirement_text: reqText.get(g.requirement_id) ?? "(requirement not found)",
      decided_by: g.decided_by,
      decision_notes: g.decision_notes,
    }));

  const deadline = rfp.submission_deadline ? new Date(rfp.submission_deadline) : null;
  const days_remaining =
    deadline && !Number.isNaN(deadline.getTime()) ? Math.ceil((deadline.getTime() - now.getTime()) / 86_400_000) : null;

  const ready = reqRows.length > 0 || fields.length > 0;
  const source_reference_ids = [
    ...new Set([...fields.flatMap((f) => f.source_reference_ids), ...gates.flatMap((g) => g.source_reference_ids), ...reqRows.flatMap((r) => r.source_reference_ids as string[])]),
  ];
  return {
    rfp,
    fields,
    counts,
    gates,
    days_remaining,
    ready,
    not_ready_reason: ready ? null : "Extraction has not run, so there are no requirements or fields to decide on.",
    source_reference_ids,
  };
}

/**
 * These summaries are the trusted half of the prompt: names, counts, states,
 * ids. Anything that came out of the RFP document (field values, requirement
 * text, the model's gate rationale) goes through `clientTextSegments`, which the
 * task fences as untrusted.
 */
export function fieldsSummary(inputs: DecisionInputs): string {
  if (inputs.fields.length === 0) return "No fields were extracted.";
  return inputs.fields
    .map(
      (f) =>
        `- ${f.field_name}: ${f.value === null ? "(not found)" : `value in untrusted segment extracted_field ${f.field_name}`} [${f.status}, confidence ${f.confidence.toFixed(2)}${f.confirmed_by ? `, confirmed by ${f.confirmed_by}` : ""}] source_reference_ids: ${f.source_reference_ids.length ? f.source_reference_ids.join(", ") : "none"}`,
    )
    .join("\n");
}

/** Client-document text behind the summaries, one fenced segment each. */
export function clientTextSegments(inputs: DecisionInputs): UntrustedText[] {
  return [
    ...inputs.fields.filter((f) => f.value !== null).map((f) => ({ source_object_type: "extracted_field", source_object_id: f.field_name, text: f.value! })),
    ...inputs.gates.map((g) => ({
      source_object_type: "requirement_gate",
      source_object_id: g.gate_id,
      text: `Requirement: ${g.requirement_text.slice(0, 200)}\nAssessment: ${g.system_rationale.slice(0, 300)}`,
    })),
  ];
}

export function requirementsAndGatesSummary(inputs: DecisionInputs): string {
  const kinds = Object.entries(inputs.counts.by_kind).map(([k, n]) => `${k} ${n}`).join(", ") || "none";
  const levels = Object.entries(inputs.counts.by_mandatory_level).map(([k, n]) => `${k} ${n}`).join(", ") || "none";
  const categories = Object.entries(inputs.counts.by_category)
    .sort((a, b) => b[1] - a[1])
    .map(([k, n]) => `${k} ${n}`)
    .join(", ") || "none";
  const gateLines =
    inputs.gates.length === 0
      ? "No gates were assessed."
      : inputs.gates
          .map(
            (g) =>
              `- gate ${g.gate_id} [${g.gate_category}] ${g.system_classification}, disposition ${g.final_disposition}${g.decided_by ? ` by ${g.decided_by}` : " (nobody has decided it)"}; text in untrusted segment requirement_gate ${g.gate_id}. source_reference_ids: ${g.source_reference_ids.length ? g.source_reference_ids.join(", ") : "none"}`,
          )
          .join("\n");
  return [
    `Requirements: ${inputs.counts.total} total. By kind: ${kinds}. By mandatory level: ${levels}.`,
    `By category: ${categories}.`,
    "",
    "Gates:",
    gateLines,
  ].join("\n");
}

export function packageCompletenessSummary(inputs: DecisionInputs): string {
  const missing = inputs.fields.filter((f) => f.status === "missing" || f.status === "ambiguous").map((f) => f.field_name);
  return [
    `Package completeness state: ${inputs.rfp.package_completeness_state.replace(/_/g, " ")}.`,
    `Deadline: ${inputs.rfp.submission_deadline ?? "not in the package yet"}.`,
    inputs.days_remaining === null ? "Days remaining: unknown." : `Days remaining: ${inputs.days_remaining}.`,
    missing.length ? `Fields still missing or ambiguous: ${missing.join(", ")}.` : "No field is missing or ambiguous.",
  ].join(" ");
}

/** No capacity model in the demo. Say so rather than invent one. */
export function capacitySnapshot(inputs: DecisionInputs): string {
  const open = inputs.gates.filter((g) => g.final_disposition === "unresolved").length;
  return `No capacity system is connected, so treat team capacity as unknown. ${open} of ${inputs.gates.length} gates are still unresolved.`;
}

/** Latest package version for the RFP, or null when none has been generated. */
export function latestPackage(db: Db, rfp_id: string): DecisionPackageRow | null {
  return (
    db
      .select()
      .from(triage_decision_packages)
      .where(eq(triage_decision_packages.rfp_id, rfp_id))
      .orderBy(desc(triage_decision_packages.version))
      .get() ?? null
  );
}

export function packageById(db: Db, decision_package_id: string): DecisionPackageRow | null {
  return (
    db
      .select()
      .from(triage_decision_packages)
      .where(eq(triage_decision_packages.decision_package_id, decision_package_id))
      .get() ?? null
  );
}

/**
 * Which judge adapter scored a package, from the event the generation wrote.
 * Read rather than assumed: the page must not claim calibrated TypeSafe scores
 * when the LLM fallback produced them.
 */
export function packageJudgeAdapter(db: Db, decision_package_id: string): string | null {
  const event = db
    .select()
    .from(workflow_events)
    .where(eq(workflow_events.related_object_id, decision_package_id))
    .get();
  const meta = (event?.metadata ?? {}) as { judge_adapter?: string | null };
  return meta.judge_adapter ?? null;
}

/** Next version number for the RFP. Versions start at 1 and never reuse. */
export function nextPackageVersion(db: Db, rfp_id: string): number {
  const row = db
    .select({ max: sql<number | null>`max(${triage_decision_packages.version})` })
    .from(triage_decision_packages)
    .where(eq(triage_decision_packages.rfp_id, rfp_id))
    .get();
  return (row?.max ?? 0) + 1;
}
