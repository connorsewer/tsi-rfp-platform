import { encodeFlag } from "@/components/tsi/governance-map";
import { unbackedSentences } from "@/components/write/citations";

/**
 * AI plan 3.6: the review queue by risk. One order for every list of answers waiting on a
 * reviewer (Today's review act, where Write lands and what it opens next, the triage self-check):
 * 1. a blocked claim, then a claim a source contradicts;
 * 2. an answer that commits TSI (the binding read at or above the policy line, D-044);
 * 3. an answer with new text: a sentence no cited source backs (AI plan phase 1);
 * 4. the rest, by governance's risk score, and an unchecked answer ahead of a checked clean one,
 *    since nobody knows yet what it says.
 * Pure: callers bring the flags, the binding read and whether the checks ran.
 */

export interface RiskInput {
  flags: ReadonlyArray<{ kind: string; verdict: string; claim_text?: string; detail?: string }>;
  /** The binding read is at or above `policy.drafting.binding_accept`. */
  binding: boolean;
  risk_score: number | null;
  /** The checks have read this version. Undefined when the caller doesn't know. */
  checked?: boolean;
}

export type RiskReason = "blocked" | "contradicted" | "commits" | "new_text" | null;

/** Why an answer sits where it does in the queue; null for the rest. */
export function riskReason(x: RiskInput): RiskReason {
  const families = x.flags.map((f) => encodeFlag(f).family);
  if (families.includes("blocked")) return "blocked";
  if (families.includes("contradicts")) return "contradicted";
  if (x.binding) return "commits";
  if (hasNewText(x.flags)) return "new_text";
  return null;
}

/** A sentence the checks found in no cited source, as Write marks it. */
export function hasNewText(flags: RiskInput["flags"]): boolean {
  return unbackedSentences(flags.map((f) => ({ kind: f.kind, verdict: f.verdict, claim_text: f.claim_text ?? "", detail: f.detail ?? "" }))).length > 0;
}

const RANK: Record<NonNullable<RiskReason>, number> = { blocked: 0, contradicted: 1, commits: 2, new_text: 3 };

/** Negative when `a` is riskier than `b`; 0 when they tie, so the caller's own order (package order) decides. */
export function compareRisk(a: RiskInput, b: RiskInput): number {
  const ra = riskReason(a);
  const rb = riskReason(b);
  return (
    (ra ? RANK[ra] : 4) - (rb ? RANK[rb] : 4) ||
    // Governance scores a clean answer 1; an unscored one sits with them, and unchecked goes first.
    (b.risk_score ?? 1) - (a.risk_score ?? 1) ||
    Number(a.checked !== false) - Number(b.checked !== false)
  );
}

/** Riskiest first; ties keep `tiebreak`'s order. */
export function byRisk<T>(rows: readonly T[], input: (row: T) => RiskInput, tiebreak: (a: T, b: T) => number = () => 0): T[] {
  const keyed = rows.map((row) => ({ row, risk: input(row) }));
  return keyed.sort((a, b) => compareRisk(a.risk, b.risk) || tiebreak(a.row, b.row)).map((k) => k.row);
}
