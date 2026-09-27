import { policy } from "@/config/policy";
import type { EvalRead } from "./judge-eval";

/**
 * AI plan phase 2.4. Where each judged policy line sits against measured reads. Every one of these
 * lines works the same way: the app acts on a Jev read when its probability is at or above the line
 * (or, for a `_min` line, below it). A labeled read says whether acting would have been right. At a
 * given line, then:
 * - a wrong act is a read the app acted on that it shouldn't have (a sound sentence flagged red,
 *   an unsupported one shown green, a gate doubted that was fine);
 * - a missed act is a read that should have moved something and stayed under the line.
 * Wrong acts are the costly kind, so the suggested line is the one that keeps them at or under the
 * target while missing the fewest. Nothing here changes a policy value: they wait for approval.
 */

export interface JudgedLine {
  /** Policy path, e.g. "drafting.citation_check_accept". */
  path: string;
  /** Some lines serve two acts (the citation line shows green and flags red); each is measured on its own. */
  view?: string;
  /** "above": the app acts at or above the line. "below": it acts under it. */
  acts: "above" | "below";
  /** What acting means, in the words the report prints. */
  act: string;
}

export const JUDGED_LINES: JudgedLine[] = [
  { path: "intake.triage_accept", acts: "above", act: "stores Jev's label for a notice" },
  { path: "decision.gate_judge_accept", acts: "above", act: "takes Jev's read of a mandatory gate" },
  { path: "decision.loss_theme_accept", acts: "above", act: "counts a loss under a theme" },
  { path: "drafting.citation_check_accept", view: "green", acts: "above", act: "shows a sentence green" },
  { path: "drafting.citation_check_accept", view: "red", acts: "above", act: "flags a sentence red" },
  { path: "drafting.requirement_coverage_min", acts: "below", act: "sends a draft back as incomplete" },
  { path: "drafting.stale_read_accept", acts: "above", act: "marks a cited source out of date" },
  { path: "drafting.binding_accept", acts: "above", act: "marks a draft as committing TSI" },
  { path: "sme.reply_answers_min", acts: "below", act: "suggests a follow-up to an expert reply" },
  { path: "sme.reply_contradicts_accept", acts: "above", act: "asks for the answer to be revised" },
  { path: "sme.subject_judge_accept", acts: "above", act: "routes a question by its judged subject" },
  { path: "sme.review_subject_accept", acts: "above", act: "names the subject area whose owner checks a drafted answer" },
  { path: "decision.field_copy_accept", acts: "above", act: "copies an extracted field onto the RFP" },
  { path: "decision.reference_file_accept", acts: "above", act: "leaves a file out of extraction as reference" },
  { path: "decision.contract_position_accept", acts: "above", act: "labels TSI's position on a contract term" },
  { path: "drafting.placement_accept", acts: "above", act: "keeps a suggested place where an instruction is met" },
  { path: "decision.outcome_read_accept", acts: "above", act: "fills the outcome form with Jev's read of pasted notes" },
  { path: "drafting.addendum_answer_accept", acts: "above", act: "links an addendum's answer to the question TSI logged" },
  { path: "drafting.reworded_accept", acts: "above", act: "links two questions to share one answer" },
  { path: "drafting.addendum_change_accept", acts: "above", act: "flags an answer an addendum changes" },
  { path: "drafting.promise_red_below", acts: "below", act: "flags a commitment red" },
  { path: "governance.number_pick_confidence_min", acts: "below", act: "holds a wrong-looking number at amber, unsure which fact it states" },
  { path: "library.fold_accept", acts: "above", act: "folds one library answer into another" },
  { path: "library.conflict_accept", acts: "above", act: "marks two library answers as in conflict" },
  { path: "library.family_accept", acts: "above", act: "groups two entries as one answer family" },
  { path: "library.topic_accept", acts: "above", act: "adds a subject tag to a library entry" },
  { path: "library.client_specific_accept", acts: "above", act: "demotes an answer as written for one client" },
  { path: "library.subject_accept", acts: "above", act: "suggests an entry's owner by its subject" },
  { path: "library.facts_red_min", acts: "above", act: "flags a library figure as wrong" },
];

export const lineKey = (l: Pick<JudgedLine, "path" | "view">) => (l.view ? `${l.path} (${l.view})` : l.path);

/** One read with its label: `probability` is what the line compares; `should_act` is the person's answer. */
export interface LabeledRead {
  /** `lineKey` of the line, e.g. "decision.gate_judge_accept" or "drafting.citation_check_accept (red)". */
  line: string;
  probability: number;
  should_act: boolean;
}

/** The current value of a policy line, read from src/config/policy.ts. */
export function currentValue(path: string): number | null {
  const [group, key] = path.split(".");
  const entry = (policy as unknown as Record<string, Record<string, { value: unknown }>>)[group]?.[key];
  return typeof entry?.value === "number" ? entry.value : null;
}

export interface Rates {
  line: number;
  /** Of the reads where acting was wrong, the share acted on. Null with none. */
  wrong_act: number | null;
  /** Of the reads where acting was right, the share left under the line. Null with none. */
  missed_act: number | null;
}

export function ratesAt(reads: LabeledRead[], line: number, acts: "above" | "below"): Rates {
  const acted = (r: LabeledRead) => (acts === "above" ? r.probability >= line : r.probability < line);
  const wrong = reads.filter((r) => !r.should_act);
  const right = reads.filter((r) => r.should_act);
  return {
    line,
    wrong_act: wrong.length ? wrong.filter(acted).length / wrong.length : null,
    missed_act: right.length ? right.filter((r) => !acted(r)).length / right.length : null,
  };
}

/** Candidate lines from 0.05 to 0.99 in steps of 0.01. */
const CANDIDATES = Array.from({ length: 95 }, (_, i) => Math.round((0.05 + i * 0.01) * 100) / 100);

/**
 * The line that keeps wrong acts at or under `target` and misses the fewest right ones; on a tie,
 * the one closest to today's value. Null when no candidate meets the target or nothing is labeled.
 */
export function lineForTarget(reads: LabeledRead[], acts: "above" | "below", target: number, current: number): Rates | null {
  const fits = CANDIDATES.map((c) => ratesAt(reads, c, acts)).filter((r) => r.wrong_act !== null && r.wrong_act <= target);
  if (!fits.length) return null;
  return fits.sort((a, b) => (a.missed_act ?? 0) - (b.missed_act ?? 0) || Math.abs(a.line - current) - Math.abs(b.line - current))[0];
}

export interface LineReport {
  key: string;
  line: JudgedLine;
  current: number | null;
  reads: number;
  should_act: number;
  at_current: Rates | null;
  at_target: Rates | null;
}

export function reportLines(reads: LabeledRead[], target: number): LineReport[] {
  return JUDGED_LINES.map((line) => {
    const key = lineKey(line);
    const mine = reads.filter((r) => r.line === key);
    const current = currentValue(line.path);
    return {
      key,
      line,
      current,
      reads: mine.length,
      should_act: mine.filter((r) => r.should_act).length,
      at_current: mine.length && current !== null ? ratesAt(mine, current, line.acts) : null,
      at_target: mine.length && current !== null ? lineForTarget(mine, line.acts, target, current) : null,
    };
  });
}

/**
 * The judge eval's reads as labeled reads for the citation line. Green needs "supports" at or above
 * the line, red needs "contradicts", so a read of another option never acts at any line.
 */
export function readsFromJudgeEval(reads: EvalRead[]): LabeledRead[] {
  return reads.flatMap((r) => {
    if (r.choice === null || r.probability === null) return [];
    return [
      { line: "drafting.citation_check_accept (green)", probability: r.choice === "supports" ? r.probability : 0, should_act: r.expected === "supports" },
      { line: "drafting.citation_check_accept (red)", probability: r.choice === "contradicts" ? r.probability : 0, should_act: r.expected === "contradicts" },
    ];
  });
}

const pct = (x: number | null) => (x === null ? "–" : `${Math.round(x * 100)}%`);

/** The report as markdown: one row per line, then what is not yet measured. */
export function linesMarkdown(reports: LineReport[], opts: { target: number; sources: string[]; generated_at: string }): string {
  const measured = reports.filter((r) => r.reads > 0);
  const waiting = reports.filter((r) => r.reads === 0);
  const out = [
    "# Policy lines against measured reads",
    "",
    `Generated ${opts.generated_at.slice(0, 16).replace("T", " ")} UTC by \`scripts/eval-policy-lines.ts\`. Every value is still pending approval in \`src/config/policy.ts\`; nothing here changes one.`,
    "",
    `A *wrong act* is a read the app acted on when a person says it shouldn't have. A *missed act* is one that should have moved something and stayed under the line. The suggested line keeps wrong acts at or under ${pct(opts.target)} and misses the fewest.`,
    "",
    `Read from: ${opts.sources.length ? opts.sources.join("; ") : "no labeled reads yet"}.`,
    "",
  ];
  if (measured.length) {
    out.push("| Line | What acting does | Reads | Now | Wrong acts | Missed acts | For ≤" + pct(opts.target) + " wrong | Missed there |", "|---|---|---|---|---|---|---|---|");
    for (const r of measured) {
      const t = r.at_target;
      out.push(`| \`${r.key}\` | ${r.line.act} | ${r.reads} (${r.should_act} should act) | ${r.current ?? "–"} | ${pct(r.at_current?.wrong_act ?? null)} | ${pct(r.at_current?.missed_act ?? null)} | ${t ? t.line.toFixed(2) : "none reaches it"} | ${t ? pct(t.missed_act) : "–"} |`);
    }
    out.push("");
  }
  if (waiting.length) {
    out.push("Not measured yet (no labeled reads):", "");
    for (const r of waiting) out.push(`- \`${r.key}\` at ${r.current ?? "–"}: ${r.line.act}.`);
    out.push("");
  }
  return out.join("\n");
}
