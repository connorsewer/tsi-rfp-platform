import type { AiGateway, JudgeQuestion } from "@/lib/ai-gateway/contracts";
import type { GATE_SYSTEM_CLASSIFICATION } from "@/lib/domain/enums";
import { mapLimit } from "@/lib/concurrency";
import { readChoice } from "@/lib/ai-gateway/judge-read";

/**
 * D-038. A second opinion on each gate AI-TASK-005 writes: Jev reads the mandatory requirement
 * against the same registered TSI facts the assessor saw. Where Jev is sure and agrees, its
 * calibrated number becomes the gate's confidence. Where Jev is sure and disagrees, the gate is
 * written `unresolved` with one sentence saying why, so it stays out of Today's "record the
 * likely passes together" and a person settles it. Nothing is decided here; `decideGate` stays
 * the only writer of a disposition.
 *
 * Checked live on 11 gates against the 23 registered facts before building: cyber insurance, a
 * Manitoba licence, 10 years' government work and a Winnipeg office read "not settled" at 0.98
 * to 1.00; ISO 27001 certification read "falls short" at 0.98 (the D3 overlay says aligned,
 * not certified), HITRUST 0.90 (removed in D3), 50,000 agents 0.92; $10B managed receivables
 * read "meets" at 0.93 and PCI DSS 0.90. A bare SOC 2 Type II read "meets" at only 0.70 (no
 * report date is registered), under the line, so the assessor's read stands.
 */

export type GateClassification = (typeof GATE_SYSTEM_CLASSIFICATION)[number];

const OPTIONS: Record<string, string> = {
  met: "The facts show TSI meets the requirement as written",
  met_with_condition: "The facts show TSI meets it only in part, or with a qualification the buyer may not accept",
  not_evidenced: "The facts say nothing that settles it either way",
  not_met: "The facts show TSI falls short of the requirement",
};
const AS_CLASSIFICATION: Record<string, GateClassification> = {
  met: "pass_candidate",
  met_with_condition: "conditional_candidate",
  not_evidenced: "unresolved",
  not_met: "likely_fail_candidate",
};
const IN_WORDS: Record<string, string> = {
  met: "meeting it",
  met_with_condition: "meeting it only with a condition",
  not_evidenced: "not settling it",
  not_met: "falling short of it",
};

const question: JudgeQuestion = {
  kind: "choice",
  id: "gate",
  question: "Judging only by TSI's registered facts, does TSI meet this mandatory requirement?",
  options: Object.keys(OPTIONS),
  descriptions: OPTIONS,
};

export interface GateRead {
  choice: string;
  probability: number;
  calibrated: boolean;
  /** Audit H12: the requirement text carried a line addressed to AI readers, taken out before the read. */
  planted?: boolean;
}

export async function judgeGates(
  gateway: Pick<AiGateway, "judge">,
  gates: Array<{ requirement_id: string; text: string }>,
  facts: string[],
  opts: { rfp_id: string; correlation_id: string },
): Promise<Map<string, GateRead>> {
  const reads = new Map<string, GateRead>();
  await mapLimit(gates, 4, async ({ requirement_id, text }) => {
    try {
      const result = await gateway.judge({ requirement: text, tsi_facts: facts }, [question], { ...opts, cache: true, feature: "gate_check" });
      const a = readChoice(result, "gate");
      if (!a || !(a.choice in OPTIONS)) return;
      reads.set(requirement_id, { choice: a.choice, probability: a.probability, calibrated: result.calibrated, ...(result.planted_removed ? { planted: true } : {}) });
    } catch {
      // Judge unavailable for this gate. The assessor's read stands.
    }
  });
  return reads;
}

export interface GateOpinion {
  system_classification: GateClassification;
  system_rationale: string;
  confidence: number;
}

const PLANTED_NOTE = "The requirement text carries a line addressed to AI readers, so a person settles it.";

/** The gate to write: the assessor's, Jev's number when they agree, unresolved when Jev is sure they don't. Pure. */
export function applyGateRead(model: GateOpinion, read: GateRead | undefined, accept: number): GateOpinion {
  // Audit H12: the assessor read the planted line too (fenced), so neither read settles this gate alone.
  if (read?.planted) return { ...model, system_classification: "unresolved", system_rationale: `${model.system_rationale} ${PLANTED_NOTE}` };
  if (!read || read.probability < accept) return model;
  const jev = AS_CLASSIFICATION[read.choice];
  if (jev === model.system_classification) return { ...model, confidence: read.probability };
  const said = `Jev reads the registered facts as ${IN_WORDS[read.choice]} (${read.probability.toFixed(2)}${read.calibrated ? "" : ", estimated"})`;
  if (model.system_classification === "unresolved") return { ...model, system_rationale: `${model.system_rationale} ${said}.` };
  return { system_classification: "unresolved", system_rationale: `${model.system_rationale} ${said}, so a person settles it.`, confidence: model.confidence };
}
