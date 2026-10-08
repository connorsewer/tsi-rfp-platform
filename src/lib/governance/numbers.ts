import type { Db } from "@/lib/domain/db";
import type { AiGateway, JudgeFeature, JudgeQuestion } from "@/lib/ai-gateway/contracts";
import { and, eq, inArray, or } from "drizzle-orm";
import { fact_values, facts_registry, rfp_opportunities, type GovernanceFlag } from "@/lib/domain/schema";
import { policy } from "@/config/policy";
import { lobLabel } from "@/lib/library/labels";

/**
 * WO-governance item 1. Every number in a draft is read against the canonical-facts
 * registry (plan §5b rule 4, adversarial review B1): green resolves, red contradicts,
 * amber is not in the registry yet. Nothing is ever rejected — a person decides.
 *
 * Overlay rows supersede registry rows with the same label (D1: headcount 10,000+
 * over 4,900), and the detail names both so nobody has to guess which one won.
 */

export type FactRow = typeof facts_registry.$inferSelect;

export type Modifier = "exact" | "at_least" | "at_most" | "approximate";

export interface NumberMention {
  /** The number as it was written, e.g. "$60B+". */
  text: string;
  value: number;
  /** "USD", "%", or the word that followed the number. Null when it stands alone. */
  unit: string | null;
  modifier: Modifier;
  /** The surrounding 80 characters, whitespace collapsed. */
  context: string;
  index: number;
}

const AT_LEAST = /^(over|more than|at least)$/i;
const AT_MOST = /^(under|less than|fewer than|up to)$/i;

/** Words that follow a number without being its unit. */
const NOT_A_UNIT = new Set(
  "in of and or the to with for a an at on by from that which per was were is are has have had we our they their it its as but than since across within into under over more less plus about".split(" "),
);

/**
 * A standard's number is part of its name, not a claim about TSI.
 * "ISO 27001" and "SOC 2" belong to the certification check, not here.
 */
const STANDARD_BEFORE = /\b(ISO(?:\/IEC)?|SOC|PCI(?: DSS)?|NIST(?: CSF)?|FIPS|HIPAA|FISMA|CSF|DSS|Type)\s*$/i;

const SCALE: Record<string, number> = { k: 1e3, m: 1e6, b: 1e9, t: 1e12 };

const NUMBER_RE =
  /(?:\b(over|more than|at least|under|less than|fewer than|up to|about|approximately|nearly|roughly)\s+)?(~)?(\$)?(\d[\d,]*(?:\.\d+)?)(?:\s?([KMBT](?![A-Za-z])))?(\+)?(?:\s?(%))?(?:\s+([A-Za-z][A-Za-z-]+))?/gi;

/** Units compare loosely: case and the plural "s" are not signal. */
export function normalizeUnit(unit: string | null): string | null {
  if (!unit) return null;
  const u = unit.trim().toLowerCase();
  if (!u) return null;
  return u.length > 3 && u.endsWith("s") ? u.slice(0, -1) : u;
}

/** Inline citation ids are not numbers. Masked, not removed, so offsets still line up. */
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

export function extractNumbers(text: string): NumberMention[] {
  const out: NumberMention[] = [];
  const masked = text.replace(UUID, (id) => " ".repeat(id.length));
  for (const m of masked.matchAll(NUMBER_RE)) {
    const [whole, prefix, tilde, dollar, digits, scale, plus, percent, word] = m;
    const index = m.index ?? 0;
    if (STANDARD_BEFORE.test(masked.slice(Math.max(0, index - 24), index))) continue;
    // Part of a longer token (an id, a version, a code), not a claim about TSI.
    if (/[A-Za-z0-9-]/.test(masked[index - 1] ?? "")) continue;

    let value = Number(digits.replace(/,/g, ""));
    if (scale) value *= SCALE[scale.toLowerCase()];

    const trailing = word && !NOT_A_UNIT.has(word.toLowerCase()) ? word.toLowerCase() : null;
    const unit = percent ? "%" : dollar ? "USD" : trailing;

    const modifier: Modifier = plus || AT_LEAST.test(prefix ?? "")
      ? "at_least"
      : AT_MOST.test(prefix ?? "")
        ? "at_most"
        : tilde || prefix
          ? "approximate"
          : "exact";

    // The written form stops before a trailing word that turned out not to be a unit.
    const written = trailing ? whole.trim() : whole.replace(/\s+[A-Za-z][A-Za-z-]+$/, "").trim();
    out.push({
      text: written,
      value,
      unit,
      modifier,
      context: text.slice(Math.max(0, index - 40), index + whole.length + 40).replace(/\s+/g, " ").trim(),
      index,
    });
  }
  return out;
}

// ------------------------------------------------------------- registry facts

export interface FactCandidate {
  label: string;
  /** The row that counts: the overlay row when one exists for this label. */
  fact: FactRow;
  /** The registry row the overlay replaced, when it did. */
  superseded: FactRow | null;
}

/** Overlay rows win over registry rows with the same label (day-1 review R5). */
export function effectiveFacts(rows: FactRow[]): FactCandidate[] {
  const byLabel = new Map<string, FactCandidate>();
  for (const row of rows) {
    const current = byLabel.get(row.label);
    if (!current) byLabel.set(row.label, { label: row.label, fact: row, superseded: null });
    else if (row.source === "demo_overlay" && current.fact.source !== "demo_overlay")
      byLabel.set(row.label, { label: row.label, fact: row, superseded: current.fact });
    else if (current.fact.source === "demo_overlay" && row.source !== "demo_overlay") current.superseded = row;
  }
  return [...byLabel.values()];
}

/** The `source` an RFP's own value carries in place of the registry's, and a line of business's. */
export const RFP_VALUE = "rfp_value";
const LOB_VALUE = "line_of_business:";

/**
 * Writer view W2: the facts an RFP's answers are read against. Its own value ("Keep for this
 * RFP") comes first, then its line of business's ("Add a scoped fact"), then the registry's,
 * which the flag still names as the row it replaced.
 */
export function factsForRfp(db: Db, rfp_id: string | null): FactCandidate[] {
  const facts = effectiveFacts(db.select().from(facts_registry).all());
  if (!rfp_id) return facts;
  const lob = db.select({ lob: rfp_opportunities.line_of_business }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get()?.lob ?? null;
  const scopes = [and(eq(fact_values.scope, "rfp"), eq(fact_values.scope_id, rfp_id)), ...(lob ? [and(eq(fact_values.scope, "line_of_business"), eq(fact_values.scope_id, lob))] : [])];
  const values = db
    .select()
    .from(fact_values)
    .where(and(inArray(fact_values.fact_id, facts.map((f) => f.fact.fact_id)), or(...scopes)))
    .all();
  if (!values.length) return facts;
  return facts.map((c) => {
    const mine = values.filter((v) => v.fact_id === c.fact.fact_id);
    const v = mine.find((x) => x.scope === "rfp") ?? mine[0];
    if (!v) return c;
    const source = v.scope === "rfp" ? RFP_VALUE : `${LOB_VALUE}${v.scope_id}`;
    return { label: c.label, fact: { ...c.fact, value_text: v.value_text, value_number: v.value_number, source }, superseded: c.fact };
  });
}

/** Same unit (or one of them unitless) and within 10x. */
export function candidatesFor(mention: NumberMention, facts: FactCandidate[]): FactCandidate[] {
  const unit = normalizeUnit(mention.unit);
  return facts.filter((c) => {
    const value = c.fact.value_number;
    if (value === null || value === 0 || mention.value === 0) return false;
    const factUnit = normalizeUnit(c.fact.unit);
    if (unit && factUnit && unit !== factUnit) return false;
    const ratio = Math.abs(value) > Math.abs(mention.value) ? Math.abs(value / mention.value) : Math.abs(mention.value / value);
    return ratio <= 10;
  });
}

const near = (a: number, b: number) => Math.abs(a - b) <= Math.abs(b) * 0.005;

/**
 * A floor accepts anything at or above it, up to twice the floor: "$60B+" is matched by 61e9
 * and by "$60B+", but "95,000 employees" doesn't pass on "10,000+" (adversarial M1).
 */
export const FLOOR_STRETCH = 2;

export function matchesFact(mention: NumberMention, fact: FactRow): boolean {
  const value = fact.value_number;
  if (value === null) return false;
  if (near(mention.value, value)) return true;
  if (/\+/.test(fact.value_text) && mention.value > value && mention.value < value * FLOOR_STRETCH) return true;
  if (mention.modifier === "at_least" && value > mention.value) return true;
  return false;
}

/** "D1 overlay", "D1 overlay, pending sign-off" or "registry". What the flag detail calls the row. */
export function sourceLabel(fact: Pick<FactRow, "source" | "fact_id" | "governance">): string {
  if (fact.source === RFP_VALUE) return "kept for this RFP";
  if (fact.source.startsWith(LOB_VALUE)) return `the ${lobLabel(fact.source.slice(LOB_VALUE.length))} value`;
  if (fact.source !== "demo_overlay") return "registry";
  const tag = /-(d\d+)-/i.exec(fact.fact_id)?.[1];
  return `${tag ? tag.toUpperCase() : "demo"} overlay${/pending/i.test(fact.governance ?? "") ? ", pending sign-off" : ""}`;
}

// -------------------------------------------------------------- the check

export const NONE_OF_THESE = "none of these";

/** `reject` is not implemented. Throwing keeps anyone from flipping it quietly (AGENTS.md rule 5). */
export function assertFlagMode(mode: "flag" | "reject" = policy.governance.number_check_mode.value): void {
  if (mode !== "flag") throw new Error(`numberCheck: mode "${mode}" is not implemented. The number check only flags.`);
}

export interface NumberCheckResult {
  flags: GovernanceFlag[];
  /** Judge calls made: one per number that had candidates. */
  calls: number;
  /** True when the judge was unreachable and only exact matches were used. */
  fallback: boolean;
  cost_usd: number;
  input_tokens: number;
  output_tokens: number;
}

export function flagFor(mention: NumberMention, candidate: FactCandidate, probability?: number, calibrated?: boolean): GovernanceFlag {
  const { fact, superseded } = candidate;
  const base = { kind: "number_check" as const, claim_text: mention.context, fact_id: fact.fact_id, probability, calibrated };
  const supersedes = superseded ? ` It supersedes the registry row, which says ${superseded.value_text}.` : "";
  return matchesFact(mention, fact)
    ? { ...base, verdict: "green", detail: `"${mention.text}" matches ${fact.label}: registry says ${fact.value_text} (${sourceLabel(fact)}).${supersedes}` }
    : { ...base, verdict: "red", detail: `"${mention.text}" is not what the registry says for ${fact.label}: registry says ${fact.value_text} (${sourceLabel(fact)}).${supersedes}` };
}

const amber = (mention: NumberMention, detail: string): GovernanceFlag => ({
  kind: "number_check",
  verdict: "amber",
  claim_text: mention.context,
  detail,
});

const NOT_IN_REGISTRY = "not in the registry yet: someone has to verify this number.";

/** Without a judge: only an exact match to a candidate counts, and it says so. */
function fallbackFlag(mention: NumberMention, candidates: FactCandidate[]): GovernanceFlag {
  const hit = candidates.find((c) => matchesFact(mention, c.fact) || (c.superseded !== null && matchesFact(mention, c.superseded)));
  if (!hit) return amber(mention, `"${mention.text}" is ${NOT_IN_REGISTRY} No judge was available, so only exact matches were checked.`);
  const flag = flagFor(mention, hit);
  return { ...flag, detail: `${flag.detail} Matched by value alone: no judge was available.` };
}

/**
 * One judge `choice` per number, over the candidate facts' labels plus
 * "none of these". The judge answers which fact the number refers to; the
 * comparison against the registry value is arithmetic, not a model's opinion.
 */
export async function numberCheck(
  db: Db,
  gateway: AiGateway,
  text: string,
  correlation_id: string,
  rfp_id: string | null = null,
  feature: JudgeFeature = "number_check",
): Promise<NumberCheckResult> {
  assertFlagMode();
  const facts = factsForRfp(db, rfp_id);
  const result: NumberCheckResult = { flags: [], calls: 0, fallback: false, cost_usd: 0, input_tokens: 0, output_tokens: 0 };

  for (const mention of extractNumbers(text)) {
    const candidates = candidatesFor(mention, facts);
    if (candidates.length === 0) {
      result.flags.push(amber(mention, `"${mention.text}" is ${NOT_IN_REGISTRY}`));
      continue;
    }
    if (result.fallback) {
      result.flags.push(fallbackFlag(mention, candidates));
      continue;
    }

    const question: JudgeQuestion = {
      kind: "choice",
      id: "fact",
      question: "Which registry fact is this number stating?",
      options: [...candidates.map((c) => c.label), NONE_OF_THESE],
      descriptions: {
        ...Object.fromEntries(candidates.map((c) => [c.label, c.fact.note ?? `${c.label}: ${c.fact.value_text}`])),
        [NONE_OF_THESE]: "The number is about something else, or about nothing in this list.",
      },
    };

    let answer;
    let calibrated = false;
    try {
      const judged = await gateway.judge({ number: mention.text, sentence: mention.context }, [question], { rfp_id, correlation_id, feature });
      result.calls += 1;
      result.cost_usd += judged.usage.cost_usd ?? 0;
      result.input_tokens += judged.usage.input_tokens;
      result.output_tokens += judged.usage.output_tokens;
      calibrated = judged.calibrated;
      answer = judged.answers.find((a) => a.id === "fact");
    } catch {
      // The judge is gone for this run. Everything from here is exact-match only.
      result.fallback = true;
      result.flags.push(fallbackFlag(mention, candidates));
      continue;
    }

    if (!answer || answer.kind !== "choice" || answer.choice === NONE_OF_THESE) {
      result.flags.push(amber(mention, `"${mention.text}" is ${NOT_IN_REGISTRY}`));
      continue;
    }
    const chosen = candidates.find((c) => c.label === answer.choice);
    if (!chosen) {
      result.flags.push(amber(mention, `"${mention.text}" is ${NOT_IN_REGISTRY}`));
      continue;
    }
    const flag = flagFor(mention, chosen, answer.probabilities[answer.choice] ?? 0, calibrated);
    // Jev audit step 7: a red rests on Jev picking the right fact. When TypeSafe isn't confident in
    // the pick, the number is left for a person rather than called wrong.
    if (flag.verdict === "red" && answer.confidence !== undefined && answer.confidence < policy.governance.number_pick_confidence_min.value) {
      result.flags.push({ ...flag, verdict: "amber", detail: `"${mention.text}" may be about ${chosen.fact.label} (registry says ${chosen.fact.value_text}), but Jev wasn't sure that is the fact it states. Someone has to verify it.` });
      continue;
    }
    result.flags.push(flag);
  }

  return result;
}
