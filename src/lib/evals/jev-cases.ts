import { and, asc, desc, eq, gte, isNotNull, isNull, ne, sql } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import type { JudgeAnswer, JudgeFeature, JudgeQuestion } from "@/lib/ai-gateway/contracts";
import { jev_cases } from "@/lib/domain/schema";
import { sha256Hex } from "@/lib/text/hash";
import { practiceIds } from "@/lib/tour/practice-scope";
import { currentValue, JUDGED_LINES, lineKey, reportLines, type LabeledRead, type LineReport } from "./policy-lines";

/**
 * Jev audit step 4. Every judged policy line measured on TSI's own cases. Live Jev reads are
 * sampled as they happen, one case per line a read would move; a person answers each case blind
 * (the question Jev was asked, without its probability), and the labelled cases give each line
 * the same report the citation line gets: wrong acts and missed acts today, and where the line
 * would sit for the 2% target. Nothing here changes a policy value; that stays Connor's call.
 *
 * Sampling favours reads near the line, where a label says the most: every read within 0.3 of it
 * is eligible, one in ten further away. Each line takes at most 20 new cases a day and holds at
 * most 150 unlabelled ones, so the table stays small. Practice RFPs never give a case (D-132).
 * The citation line keeps its own pairs (D-116), and the number check is measured by its sheet.
 */

/** Which read moves which line. `option` is the choice acted on: a fixed option, or whatever Jev chose. */
interface CaseRule {
  feature: JudgeFeature;
  /** The answer id; `q*` matches every per-question id of a batched read. */
  answer: string;
  line: string;
  option?: string | "chosen";
  /** What the line compares: the option's probability (default) or TypeSafe's confidence in the pick. */
  signal?: "confidence";
}

export const CASE_RULES: CaseRule[] = [
  { feature: "intake_triage", answer: "fit", line: "intake.triage_accept", option: "chosen" },
  { feature: "intake_triage", answer: "lob", line: "intake.triage_accept", option: "chosen" },
  { feature: "intake_triage", answer: "kind", line: "intake.triage_accept", option: "chosen" },
  { feature: "gate_check", answer: "gate", line: "decision.gate_judge_accept", option: "chosen" },
  { feature: "loss_themes", answer: "*", line: "decision.loss_theme_accept" },
  { feature: "coverage", answer: "coverage", line: "drafting.requirement_coverage_min" },
  { feature: "stale_read", answer: "stale", line: "drafting.stale_read_accept", option: "likely_stale" },
  { feature: "library_stale", answer: "stale", line: "drafting.stale_read_accept", option: "likely_stale" },
  { feature: "binding", answer: "binding", line: "drafting.binding_accept" },
  { feature: "draft_read", answer: "coverage", line: "drafting.requirement_coverage_min" },
  { feature: "draft_read", answer: "binding", line: "drafting.binding_accept" },
  { feature: "draft_read", answer: "review", line: "sme.review_subject_accept", option: "chosen" },
  { feature: "expert_reply", answer: "answers", line: "sme.reply_answers_min" },
  { feature: "expert_reply", answer: "contradicts", line: "sme.reply_contradicts_accept" },
  { feature: "subject_route", answer: "q*", line: "sme.subject_judge_accept", option: "chosen" },
  { feature: "field_check", answer: "citation", line: "decision.field_copy_accept", option: "supports" },
  { feature: "file_reference", answer: "reference", line: "decision.reference_file_accept" },
  { feature: "contract_position", answer: "position", line: "decision.contract_position_accept", option: "chosen" },
  { feature: "placement", answer: "meets", line: "drafting.placement_accept" },
  { feature: "outcome_result", answer: "result", line: "decision.outcome_read_accept", option: "chosen" },
  { feature: "addendum_answer", answer: "answers_logged", line: "drafting.addendum_answer_accept" },
  { feature: "reworded", answer: "same_ask", line: "drafting.reworded_accept" },
  { feature: "addendum_impact", answer: "changes", line: "drafting.addendum_change_accept" },
  { feature: "promise", answer: "promise", line: "drafting.promise_red_below" },
  { feature: "number_check", answer: "fact", line: "governance.number_pick_confidence_min", option: "chosen", signal: "confidence" },
  { feature: "library_refine", answer: "interchangeable", line: "library.fold_accept" },
  { feature: "library_refine", answer: "contradicts", line: "library.conflict_accept" },
  { feature: "library_inbox", answer: "interchangeable", line: "library.fold_accept" },
  { feature: "library_families", answer: "same_question", line: "library.family_accept" },
  { feature: "library_tagging", answer: "topic", line: "library.topic_accept", option: "chosen" },
  { feature: "library_tagging", answer: "client_specific", line: "library.client_specific_accept" },
  { feature: "library_tagging", answer: "subject", line: "library.subject_accept", option: "chosen" },
];

/** A choice of "none" never acts, so it is never a case. */
const NEVER_ACTS = new Set(["none"]);
const NEAR = 0.3;
const FAR_SHARE = 0.1;
export const DAILY_PER_LINE = 20;
export const OPEN_PER_LINE = 150;
const TEXT_CHARS = 1_500;

const matches = (rule: CaseRule, id: string) => rule.answer === "*" || rule.answer === id || (rule.answer.endsWith("*") && id.startsWith(rule.answer.slice(0, -1)));

/** Long texts clipped so a case stays readable and the table small; lists keep their first twelve items. */
export function clipState(value: unknown): unknown {
  if (typeof value === "string") return value.length > TEXT_CHARS ? `${value.slice(0, TEXT_CHARS)}…` : value;
  if (Array.isArray(value)) return value.slice(0, 12).map(clipState);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, clipState(v)]));
  return value;
}

export interface CaseCandidate {
  line: string;
  question: string;
  state: Record<string, unknown>;
  probability: number;
}

/** The cases one read gives: one per answer a rule maps to a line. Pure, so it can be tested without a db. */
export function casesFromRead(feature: JudgeFeature | undefined, state: Record<string, unknown>, questions: JudgeQuestion[], answers: JudgeAnswer[]): CaseCandidate[] {
  if (!feature) return [];
  const rules = CASE_RULES.filter((r) => r.feature === feature);
  if (!rules.length) return [];
  const out: CaseCandidate[] = [];
  for (const answer of answers) {
    const rule = rules.find((r) => matches(r, answer.id));
    const q = questions.find((x) => x.id === answer.id);
    if (!rule || !q || q.kind === "score") continue;
    // A batched read (subject routing) asks about one item per id; the case carries only that item.
    const own = batchedItem(state, answer.id);
    if (answer.kind === "noul" && q.kind === "noul") {
      if (typeof answer.probability === "number") out.push({ line: rule.line, question: q.question, state: own, probability: answer.probability });
      continue;
    }
    if (answer.kind !== "choice" || q.kind !== "choice") continue;
    const option = rule.option === "chosen" ? answer.choice : rule.option;
    if (!option || NEVER_ACTS.has(option)) continue;
    const probability = rule.signal === "confidence" ? answer.confidence : answer.probabilities?.[option];
    if (typeof probability !== "number") continue;
    const described = q.descriptions?.[option] ? `${option.replace(/_/g, " ")} (${q.descriptions[option]})` : option.replace(/_/g, " ");
    out.push({ line: rule.line, question: `${q.question.replace(/ q\d+ /, " ")} Is it: ${described}?`, state: own, probability });
  }
  return out;
}

function batchedItem(state: Record<string, unknown>, id: string): Record<string, unknown> {
  const items = state.questions;
  if (!/^q\d+$/.test(id) || !Array.isArray(items)) return state;
  const item = items.find((x) => (x as { id?: string })?.id === id) as { text?: string } | undefined;
  return item ? { question: item.text ?? "" } : state;
}

/** The line a case measures, from the policy the app reads now. */
const lineValue = (key: string) => {
  const line = JUDGED_LINES.find((l) => lineKey(l) === key);
  return line ? currentValue(line.path) : null;
};

/**
 * Keeps the cases worth a label. Called after a Jev read is logged; it never throws into the read
 * and never costs a call. `random` is injectable for tests.
 */
export function captureCases(
  db: Db,
  read: { feature: JudgeFeature | undefined; state: Record<string, unknown>; questions: JudgeQuestion[]; answers: JudgeAnswer[]; rfp_id: string | null; jev_model: string | null; calibrated: boolean },
  opts: { random?: () => number; now?: Date } = {},
): number {
  if (!read.calibrated) return 0;
  if (read.rfp_id && practiceIds(db).has(read.rfp_id)) return 0;
  const random = opts.random ?? Math.random;
  const dayStart = new Date(opts.now ?? new Date());
  dayStart.setUTCHours(0, 0, 0, 0);
  let kept = 0;
  for (const c of casesFromRead(read.feature, read.state, read.questions, read.answers)) {
    const line = lineValue(c.line);
    if (line === null) continue;
    if (Math.abs(c.probability - line) > NEAR && random() >= FAR_SHARE) continue;
    const today = db.select({ n: sql<number>`count(*)` }).from(jev_cases).where(and(eq(jev_cases.line, c.line), gte(jev_cases.sampled_at, dayStart.toISOString()))).get();
    if (Number(today?.n ?? 0) >= DAILY_PER_LINE) continue;
    const open = db.select({ n: sql<number>`count(*)` }).from(jev_cases).where(and(eq(jev_cases.line, c.line), isNull(jev_cases.label))).get();
    if (Number(open?.n ?? 0) >= OPEN_PER_LINE) continue;
    const state = clipState(c.state) as Record<string, unknown>;
    const case_id = sha256Hex(JSON.stringify({ line: c.line, question: c.question, state }));
    const r = db
      .insert(jev_cases)
      .values({ case_id, line: c.line, feature: read.feature!, question: c.question, state, probability: c.probability, jev_model: read.jev_model, rfp_id: read.rfp_id, ...(opts.now ? { sampled_at: opts.now.toISOString() } : {}) })
      .onConflictDoNothing()
      .run();
    kept += r.changes;
  }
  return kept;
}

export type JevCase = typeof jev_cases.$inferSelect;
export const CASE_LABELS = ["yes", "no", "skip"] as const;

/**
 * The next case to label: from the line with the fewest labels, so every line gets measured
 * before any one gets more. Within a line, a stable order that says nothing about Jev's read.
 */
export function nextCase(db: Db): JevCase | undefined {
  const lines = db
    .select({ line: jev_cases.line, labeled: sql<number>`sum(case when ${jev_cases.label} is not null and ${jev_cases.label} != 'skip' then 1 else 0 end)`, open: sql<number>`sum(case when ${jev_cases.label} is null then 1 else 0 end)` })
    .from(jev_cases)
    .groupBy(jev_cases.line)
    .all()
    .filter((l) => Number(l.open) > 0)
    .sort((a, b) => Number(a.labeled) - Number(b.labeled) || a.line.localeCompare(b.line));
  if (!lines.length) return undefined;
  return db.select().from(jev_cases).where(and(eq(jev_cases.line, lines[0].line), isNull(jev_cases.label))).orderBy(asc(jev_cases.case_id)).get();
}

export function lastLabeledCase(db: Db): JevCase | undefined {
  return db.select().from(jev_cases).where(isNotNull(jev_cases.label)).orderBy(desc(jev_cases.labeled_at)).get();
}

export type CaseResult = { ok: true } | { ok: false; error: string };

export function recordCaseLabel(db: Db, input: { case_id: string; label: string; actor_id: string }): CaseResult {
  if (!(CASE_LABELS as readonly string[]).includes(input.label)) return { ok: false, error: "Pick yes, no or skip." };
  const row = db.select({ id: jev_cases.case_id }).from(jev_cases).where(eq(jev_cases.case_id, input.case_id)).get();
  if (!row) return { ok: false, error: "That case isn't in the sample any more." };
  db.update(jev_cases).set({ label: input.label, labeled_by: input.actor_id, labeled_at: new Date().toISOString() }).where(eq(jev_cases.case_id, input.case_id)).run();
  return { ok: true };
}

export function clearCaseLabel(db: Db, case_id: string): CaseResult {
  const row = db.select({ label: jev_cases.label }).from(jev_cases).where(eq(jev_cases.case_id, case_id)).get();
  if (!row?.label) return { ok: false, error: "That case has no label to undo." };
  db.update(jev_cases).set({ label: null, labeled_by: null, labeled_at: null }).where(eq(jev_cases.case_id, case_id)).run();
  return { ok: true };
}

export interface CaseProgress {
  total: number;
  labeled: number;
  left: number;
}

export function caseProgress(db: Db): CaseProgress {
  const r = db
    .select({ total: sql<number>`count(*)`, left: sql<number>`sum(case when ${jev_cases.label} is null then 1 else 0 end)`, skipped: sql<number>`sum(case when ${jev_cases.label} = 'skip' then 1 else 0 end)` })
    .from(jev_cases)
    .get();
  const total = Number(r?.total ?? 0);
  const left = Number(r?.left ?? 0);
  return { total, left, labeled: total - left - Number(r?.skipped ?? 0) };
}

/**
 * A labelled case as the policy report reads it. The person answered the question Jev was asked,
 * so for a line that acts above it "yes" means acting was right; for a `_min` or `_below` line the
 * app acts when the probability is low, so "no" means acting was right.
 */
export function labeledCaseReads(db: Db): LabeledRead[] {
  const acts = new Map(JUDGED_LINES.map((l) => [lineKey(l), l.acts] as const));
  return db
    .select({ line: jev_cases.line, probability: jev_cases.probability, label: jev_cases.label })
    .from(jev_cases)
    .where(and(isNotNull(jev_cases.label), ne(jev_cases.label, "skip")))
    .all()
    .flatMap((r) => {
      const a = acts.get(r.line);
      if (!a) return [];
      return [{ line: r.line, probability: r.probability, should_act: a === "above" ? r.label === "yes" : r.label === "no" }];
    });
}

export interface CaseLineRow extends LineReport {
  /** Cases waiting for a label. */
  open: number;
}

/** Every line with its labelled count, where it sits now, and the line for the target. */
export function caseLines(db: Db, target: number, extra: LabeledRead[] = []): CaseLineRow[] {
  const open = new Map(
    db
      .select({ line: jev_cases.line, n: sql<number>`count(*)` })
      .from(jev_cases)
      .where(isNull(jev_cases.label))
      .groupBy(jev_cases.line)
      .all()
      .map((r) => [r.line, Number(r.n)] as const),
  );
  return reportLines([...labeledCaseReads(db), ...extra], target).map((r) => ({ ...r, open: open.get(r.key) ?? 0 }));
}
