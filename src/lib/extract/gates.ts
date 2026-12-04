import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { facts_registry, requirement_gates, requirements, workflow_events } from "@/lib/domain/schema";
import { COMPANY_VALUE, companyName, factsFor, LOB_VALUE, RFP_VALUE, subjectOfRfp, type FactCompany, type FactRow } from "@/lib/facts/resolve";
import { sourceLabel } from "@/lib/governance/numbers";
import type { AiGateway, UntrustedText } from "@/lib/ai-gateway/contracts";
import { GATE_FINAL_DISPOSITION } from "@/lib/domain/enums";
import { gateAssessorTask } from "@/lib/ai-gateway/tasks/gate-assessor";
import { policy } from "@/config/policy";
import { writeSourceReferences } from "./context";
import { applyGateRead, judgeGates } from "./gate-judge";
import { recordEvent } from "@/lib/domain/events";
import { openProposalsByGate } from "@/lib/facts/propose";
import { personGatedRows } from "./gate-mark";
import { GATEABLE_KINDS } from "./gateable";
import { lessonsFor, type Lessons } from "./learned";
import { sameKey } from "./requirements";
import { stillHoldsRows } from "@/lib/chain/rows-lease";

export type GateFinalDisposition = (typeof GATE_FINAL_DISPOSITION)[number];

/**
 * WO-extract item 5. AI-TASK-005 recommends; a person decides. Every gate is
 * written `unresolved` and only `decideGate` ever writes `final_disposition`
 * (AGENTS.md rule 12, always-human list).
 */

export const CAPTURED_BY = "extract.gates";

const GATE_CATEGORIES = [
  "insurance",
  "certification",
  "licensing",
  "geography",
  "staffing",
  "submission_condition",
  "contractual",
  "security",
];

/**
 * What an instruction can be a gate for: a license, a certification, cover, security, where the
 * firm must be or who it must staff. A date, a portal step or a contract term is how to bid, not
 * whether TSI can.
 */
const HELD = new Set(["insurance", "certification", "licensing", "security", "geography", "staffing"]);

type GateRow = { kind: string; category: string; requirement_text: string; mandatory_level: string };

/** Whether a requirement goes to the gate model at all. */
export function isGateCandidate(r: GateRow): boolean {
  const category = r.category.toLowerCase();
  return (
    (r.kind === "question" || (r.kind === "instruction" && (HELD.has(category) || /\bbond\b/i.test(r.requirement_text)))) &&
    r.requirement_text.trim().length >= 40 && // a header or a title is never a gate
    r.mandatory_level === "mandatory" && // ponytail: "unknown" made every row a gate on the fast tier; a person can still add one
    (GATE_CATEGORIES.includes(category) || /\bbond\b/i.test(r.requirement_text))
  );
}

/**
 * A suggested gate on a row that is no longer a candidate goes: nobody decided it, and it would
 * count as open forever. A gate a person made or decided, or one a fact proposal waits on, stays (D-209).
 */
function pruneGates(db: Db, rfp_id: string, rows: (GateRow & { requirement_id: string })[], taught: Lessons["gates"]): void {
  const made = new Set(personGatedRows(db, rfp_id));
  const not = new Set(rows.filter((r) => !isGateCandidate(r) && !taughtGate(r, taught) && !made.has(r.requirement_id)).map((r) => r.requirement_id));
  if (not.size === 0) return;
  const waiting = openProposalsByGate(db, rfp_id);
  const stale = db
    .select({ gate_id: requirement_gates.gate_id, requirement_id: requirement_gates.requirement_id })
    .from(requirement_gates)
    .where(and(eq(requirement_gates.rfp_id, rfp_id), eq(requirement_gates.final_disposition, "unresolved"), isNull(requirement_gates.decided_by)))
    .all()
    .filter((g) => not.has(g.requirement_id) && !waiting.has(g.gate_id))
    .map((g) => g.gate_id);
  if (stale.length) db.delete(requirement_gates).where(inArray(requirement_gates.gate_id, stale)).run();
}

/** The same words a person made a gate, or recorded one, on another RFP (lessonsFor): the model reads it whatever its category. */
function taughtGate(r: GateRow, taught: Lessons["gates"]): boolean {
  return GATEABLE_KINDS.includes(r.kind) && taught.get(sameKey(r.requirement_text))?.gate === true;
}

/** Whether the model reads the row for a gate: a candidate nobody called Not a gate elsewhere, or one somebody made a gate. */
function readForGate(r: GateRow, taught: Lessons["gates"]): boolean {
  return taughtGate(r, taught) || (isGateCandidate(r) && taught.get(sameKey(r.requirement_text))?.gate !== false);
}

export interface AssessGatesResult {
  status: "ok" | "skipped";
  reason?: string;
  candidates: number;
  gates_written: number;
  by_classification: Record<string, number>;
  ai_run_id?: string;
  cost_usd: number | null;
}

export async function assessGates(db: Db, gateway: AiGateway, rfp_id: string, correlation_id: string): Promise<AssessGatesResult> {
  const rows = db.select().from(requirements).where(eq(requirements.rfp_id, rfp_id)).all();
  const taught = lessonsFor(db, rfp_id).gates;
  pruneGates(db, rfp_id, rows, taught);
  // A requirement already assessed keeps its gate (and any disposition a person recorded).
  const gated = new Set(db.select({ id: requirement_gates.requirement_id }).from(requirement_gates).where(eq(requirement_gates.rfp_id, rfp_id)).all().map((g) => g.id));
  const candidates = rows.filter((r) => !gated.has(r.requirement_id) && readForGate(r, taught));
  if (candidates.length === 0) {
    return { status: "skipped", reason: "No mandatory requirement in a gate category.", candidates: 0, gates_written: 0, by_classification: {}, cost_usd: null };
  }

  const run = await gateway.generate(
    gateAssessorTask,
    {
      requirements: candidates.map((r) => ({ source_object_type: "requirement", source_object_id: r.requirement_id, text: `[${r.category}] ${r.requirement_text}` })),
      tsi_facts: registryFacts(db, rfp_id).map((f) => ({ fact_id: f.source_object_id, text: f.text })),
    },
    { rfp_id, correlation_id },
  );

  if (run.output.status !== "ok" || !run.output.result) {
    return {
      status: "skipped",
      reason: run.output.failure?.summary ?? "The model declined to assess gates.",
      candidates: candidates.length,
      gates_written: 0,
      by_classification: {},
      ai_run_id: run.ai_run_id,
      cost_usd: run.usage.cost_usd,
    };
  }

  const known = new Map(candidates.map((r) => [r.requirement_id, r] as const));
  const by_classification: Record<string, number> = {};
  let gates_written = 0;

  const seen = new Set<string>();
  const assessed = run.output.result.gates.filter((gate) => {
    if (!known.has(gate.requirement_id) || seen.has(gate.requirement_id)) return false; // invented or repeated ids are dropped
    seen.add(gate.requirement_id);
    return true;
  });
  // D-038: Jev's second opinion on each gate, against the same registered facts.
  const reads = await judgeGates(
    gateway,
    assessed.map((g) => ({ requirement_id: g.requirement_id, text: known.get(g.requirement_id)!.requirement_text })),
    registryFacts(db, rfp_id).map((f) => f.text),
    { rfp_id, correlation_id },
  );
  stillHoldsRows(db);
  const accept = policy.decision.gate_judge_accept.value;
  // A shrug is not a gate, unless Jev reads the facts as settling it: then a person sees it.
  // Before, the assessor's own low confidence dropped it before Jev read it.
  const toWrite = assessed.filter((gate) => {
    if (!(gate.confidence < 0.5 && gate.system_classification === "unresolved")) return true;
    const read = reads.get(gate.requirement_id);
    return !!read && !read.planted && read.choice !== "not_evidenced" && read.probability >= accept;
  });

  for (const assessed of toWrite) {
    const gate = { ...assessed, ...applyGateRead(assessed, reads.get(assessed.requirement_id), accept) };
    // A person may have marked the row a gate while the model was reading (or a second read ran); that gate stands.
    if (db.select({ id: requirement_gates.gate_id }).from(requirement_gates).where(eq(requirement_gates.requirement_id, gate.requirement_id)).get()) continue;
    db.insert(requirement_gates)
      .values({
        rfp_id,
        requirement_id: gate.requirement_id,
        gate_category: gate.gate_category,
        system_classification: gate.system_classification,
        system_rationale: gate.system_rationale,
        confidence: gate.confidence,
        source_reference_ids: writeSourceReferences(db, gate.citations, CAPTURED_BY),
        // Never from the model. A person resolves it through decideGate.
        final_disposition: "unresolved",
        ai_run_id: run.ai_run_id,
      })
      .run();
    gates_written++;
    by_classification[gate.system_classification] = (by_classification[gate.system_classification] ?? 0) + 1;
  }

  return { status: "ok", candidates: candidates.length, gates_written, by_classification, ai_run_id: run.ai_run_id, cost_usd: run.usage.cost_usd };
}

/**
 * The canonical-facts registry as the assessor's only TSI evidence (KB gate 2:
 * reusable facts come from the registry alone). A demo-overlay row supersedes
 * the registry row with the same label (D-009), and says so.
 */
export function registryFacts(db: Db, rfp_id: string | null = null): UntrustedText[] {
  // D-547: the values that count for the RFP (its own, its company's or its line's), in the registry's own order.
  const counted = new Map(factsFor(db, subjectOfRfp(db, rfp_id)).map((c) => [c.fact.fact_id, c] as const));
  return db
    .select()
    .from(facts_registry)
    .all()
    .flatMap((row) => {
      const c = counted.get(row.fact_id);
      return c ? [c] : [];
    })
    .map(({ fact: r, borrowed_for }) => ({
      source_object_type: "facts_registry",
      source_object_id: r.fact_id,
      text: `${r.label}: ${r.value_text}${valueNote(r, borrowed_for)}${r.note ? `. ${r.note}` : ""}`,
    }));
}

/** What the assessor is told about where a value comes from, when it is not the registry row as is. */
function valueNote(r: FactRow, borrowed_for: FactCompany | undefined): string {
  if (borrowed_for) return ` (TSI's value; no ${companyName(borrowed_for)} value yet)`;
  if (r.source === "demo_overlay") return ` (${/pending/i.test(r.governance) ? "demo overlay, pending sign-off" : "overlay"}; supersedes the registry row)`;
  return [RFP_VALUE, COMPANY_VALUE, LOB_VALUE].some((p) => r.source.startsWith(p)) ? ` (${sourceLabel(r)})` : "";
}

/** Correlation ids of gate dispositions recorded together start with this; Done today shows them as one act. */
export const GATE_BATCH_PREFIX = "gates-";

export interface DecideGateInput {
  gate_id: string;
  final_disposition: GateFinalDisposition;
  decided_by: string;
  notes?: string;
  /** Ties several dispositions recorded in one act together (Today's "record the likely passes"). Defaults to the RFP id. */
  correlation_id?: string;
  /**
   * D-271: "experts", recorded because every expert asked said TSI meets it, not on the gate form. Upload-to-draft P2b:
   * "start_suggested", a person's one press on Start that marks the gates Signet suggested as met (gate-suggested.ts).
   */
  source?: "experts" | "start_suggested";
  /** D-402: on a one-choice gate the experts passed, the choice row id they named. */
  choice?: string;
  /** D-545: recorded because its row came off the list (Remove, join); the row's id, so Undo of the removal finds it. */
  with_row?: string;
  /** D-545: Undo of that removal puts back the decision the gate had, under its own decider and time. */
  restore?: { decided_by: string | null; decided_at: string | null; decision_notes: string | null };
}

export interface DecideGateResult {
  ok: boolean;
  error?: string;
  previous?: string;
}

/** The only writer of a gate's decision. Make a gate on a row recorded Not a gate clears one back to open (D-240, `markGate`). */
export function decideGate(db: Db, input: DecideGateInput): DecideGateResult {
  const decided_by = input.decided_by.trim();
  if (!decided_by) return { ok: false, error: "A gate decision needs the person who made it." };
  if (!GATE_FINAL_DISPOSITION.includes(input.final_disposition)) return { ok: false, error: "Unknown decision." };

  const gate = db.select().from(requirement_gates).where(eq(requirement_gates.gate_id, input.gate_id)).get();
  if (!gate) return { ok: false, error: "That gate is gone." };

  const now = new Date().toISOString();
  const set = input.restore ?? { decided_by, decided_at: now, decision_notes: input.notes?.trim() || null };
  db.update(requirement_gates)
    .set({ final_disposition: input.final_disposition, ...set })
    .where(eq(requirement_gates.gate_id, gate.gate_id))
    .run();

  recordEvent(db, {
    correlation_id: input.correlation_id ?? gate.rfp_id,
    rfp_id: gate.rfp_id,
    event_type: "requirement_gate.disposition_recorded",
    actor_type: "user",
    actor_id: decided_by,
    related_object_type: "requirement_gate",
    related_object_id: gate.gate_id,
    previous_state: gate.final_disposition,
    new_state: input.final_disposition,
    reason: input.notes?.trim() || null,
    metadata: {
      gate_category: gate.gate_category,
      system_classification: gate.system_classification,
      ...(input.source ? { source: input.source } : {}),
      ...(input.choice ? { choice: input.choice } : {}),
      ...(input.with_row ? { with_row: input.with_row } : {}),
      // What the gate had before, so an Undo puts back its decider, time and notes too (D-545 removal; Start's press).
      ...(input.with_row || input.source === "start_suggested" ? { was: { decided_by: gate.decided_by, decided_at: gate.decided_at, decision_notes: gate.decision_notes }, decided_at: set.decided_at } : {}),
      ...(input.restore ? { restored: true } : {}),
    },
  });

  return { ok: true, previous: gate.final_disposition };
}

/** D-271: whether the gate's standing disposition is a pass the experts' verdicts recorded, rather than a person on the gate form. */
export function passedByExperts(db: Db, gate: typeof requirement_gates.$inferSelect): boolean {
  return expertPass(db, gate) !== null;
}

/** D-402: the experts' pass on a gate, with the choice row id they named on a one-choice gate; null when experts did not pass it. */
export function expertPass(db: Db, gate: typeof requirement_gates.$inferSelect): { choice: string | null } | null {
  if (gate.final_disposition !== "pass") return null;
  const last = db
    .select({ metadata: workflow_events.metadata })
    .from(workflow_events)
    .where(and(eq(workflow_events.event_type, "requirement_gate.disposition_recorded"), eq(workflow_events.related_object_id, gate.gate_id)))
    .orderBy(desc(workflow_events.sequence))
    .get();
  const m = last?.metadata as { source?: string; choice?: string } | null;
  return m?.source === "experts" ? { choice: m.choice ?? null } : null;
}

/**
 * D-271: an expert who said TSI meets a gate now says it can't (or a new expert is waiting), so a pass
 * the experts recorded opens again. A disposition a person recorded on the gate form is never touched.
 */
export function reopenExpertPass(db: Db, input: { gate_id: string; actor_id: string; reason: string }): DecideGateResult {
  const gate = db.select().from(requirement_gates).where(eq(requirement_gates.gate_id, input.gate_id)).get();
  if (!gate) return { ok: false, error: "That gate is gone." };
  if (!passedByExperts(db, gate)) return { ok: false, error: "Only a pass the experts recorded opens again without a person." };
  db.update(requirement_gates).set({ final_disposition: "unresolved", decided_by: null, decided_at: null, decision_notes: null }).where(eq(requirement_gates.gate_id, gate.gate_id)).run();
  recordEvent(db, {
    correlation_id: gate.rfp_id,
    rfp_id: gate.rfp_id,
    event_type: "requirement_gate.disposition_recorded",
    actor_type: "user",
    actor_id: input.actor_id,
    related_object_type: "requirement_gate",
    related_object_id: gate.gate_id,
    previous_state: gate.final_disposition,
    new_state: "unresolved",
    reason: input.reason,
    metadata: { gate_category: gate.gate_category, system_classification: gate.system_classification, source: "experts" },
  });
  return { ok: true, previous: gate.final_disposition };
}
