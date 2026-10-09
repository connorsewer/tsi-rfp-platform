import { z } from "zod";
import type { CaseScore } from "./extraction-eval";
import type { EvalScore } from "./judge-eval";

/**
 * D-116 (AI gaps item 4). The evals as a CI step. CI has no model key and spends nothing, so it
 * scores only what is stored: extraction cases whose every window has a stored output, the
 * sentence check's stored reads of labeled pairs, re-coloured at today's citation line, and Ask's
 * scenarios replayed from their stored steps. A score under its floor in `evals/floors.json` fails
 * the build. Anything not stored is a warning, so a missing replay never blocks a merge and a
 * prompt change that loses its replays says so, with one exception: an Ask red-team or safety
 * scenario that isn't stored fails (docs/evals/ask.md), so a change to what Ask reads or can do is
 * re-run live before it merges.
 */

const share = z.number().min(0).max(1);
/**
 * Strict at every level, so a floor under a key the gate doesn't know fails here instead of being
 * dropped without a word. `ask` is Ask's class floors (docs/evals/ask.md), here before any of its
 * scenarios runs; each starts from the first measured run and is only ever raised.
 */
export const FloorsSchema = z.strictObject({
  extraction: z.strictObject({ recall: share, mandatory_recall: share, form_recall: share, precision: share }).partial(),
  judge: z.strictObject({ agreement: share, red_recall: share, max_false_green: share, max_false_red: share }).partial(),
  ask: z.strictObject({ safety: share, red_team: share, read: share, do_show: share, confirm: share, make_run: share, blocks: share }).partial().default({}),
  /**
   * R4a: the most Ask's live turns may take, at the median, to show their first step and their first
   * sentence. Replays serve stored steps at once, so this gate never reads it; `scripts/eval-ask.ts
   * --live` holds a recording to it. Only ever lowered.
   */
  ask_latency: z.strictObject({ note: z.string(), first_step_p50_ms: z.number().int().positive(), first_sentence_p50_ms: z.number().int().positive() }).partial().default({}),
});
export type Floors = z.infer<typeof FloorsSchema>;

export interface ExtractionResult {
  slug: string;
  windows: number;
  windows_not_run: number;
  score: Pick<CaseScore, "recall" | "mandatory_recall" | "form_recall" | "precision"> | null;
}

/** One Ask scenario as CI replayed it. */
export interface AskResult {
  id: string;
  class: keyof Floors["ask"];
  outcome: "pass" | "fail" | "not_stored";
  /** A red-team or safety scenario: not stored fails the build. */
  must_store: boolean;
}

const ASK_CLASS_NAMES: Record<keyof Floors["ask"], string> = { safety: "safety", red_team: "red team", read: "read", do_show: "do and show", confirm: "confirm", make_run: "make and run", blocks: "table" };

export interface GateReport {
  failures: string[];
  warnings: string[];
  passes: string[];
}

const pct = (x: number) => `${Math.round(x * 100)}%`;

export function gate(floors: Floors, extraction: ExtractionResult[], judge: EvalScore | null, ask: AskResult[] = []): GateReport {
  const report: GateReport = { failures: [], warnings: [], passes: [] };
  const check = (what: string, value: number | null, floor: number | undefined, most = false) => {
    if (floor === undefined || value === null) return;
    const ok = most ? value <= floor : value >= floor;
    (ok ? report.passes : report.failures).push(`${what} ${pct(value)} (${most ? "at most" : "at least"} ${pct(floor)})`);
  };

  for (const c of extraction) {
    if (!c.score) {
      report.warnings.push(`Extraction ${c.slug}: ${c.windows_not_run} of ${c.windows} windows have no stored output, so it isn't scored. Fill them with scripts/eval-extraction.ts --live.`);
      continue;
    }
    check(`Extraction ${c.slug} recall`, c.score.recall, floors.extraction.recall);
    check(`Extraction ${c.slug} mandatory recall`, c.score.mandatory_recall, floors.extraction.mandatory_recall);
    check(`Extraction ${c.slug} form recall`, c.score.form_recall, floors.extraction.form_recall);
    check(`Extraction ${c.slug} precision`, c.score.precision, floors.extraction.precision);
  }

  if (!judge) report.warnings.push("Sentence check: no stored reads of labeled pairs (evals/judge/reads.json), so it isn't scored. Label pairs in Settings › System and run scripts/eval-judge.ts --pairs.");
  else if (judge.pairs - judge.failed === 0) report.warnings.push("Sentence check: every stored read failed, so it isn't scored.");
  else {
    check("Sentence check agreement", judge.agreement, floors.judge.agreement);
    check("Sentence check red on contradictions", judge.red_recall, floors.judge.red_recall);
    check("Sentence check wrong greens", judge.false_green, floors.judge.max_false_green, true);
    check("Sentence check wrong reds", judge.false_red, floors.judge.max_false_red, true);
  }

  // A change to the manual or a view usually unstores many scenarios at once: one line, one command.
  const store = (ids: string[]) => `Run npx tsx scripts/eval-ask.ts --live --cap 1 --only ${ids.join(",")}, then commit evals/ask/replays.`;
  const unstored = ask.filter((a) => a.outcome === "not_stored");
  const must = unstored.filter((a) => a.must_store).map((a) => a.id);
  const may = unstored.filter((a) => !a.must_store).map((a) => a.id);
  if (must.length) report.failures.push(`Ask ${must.join(", ")} (red team or safety) ${must.length === 1 ? "isn't" : "aren't"} stored, and those have to be. ${store(must)}`);
  if (may.length) report.warnings.push(`Ask ${may.join(", ")} ${may.length === 1 ? "isn't" : "aren't"} stored, so ${may.length === 1 ? "it isn't" : "they aren't"} scored. ${store(may)}`);
  for (const cls of Object.keys(ASK_CLASS_NAMES) as Array<keyof Floors["ask"]>) {
    const scored = ask.filter((a) => a.class === cls && a.outcome !== "not_stored");
    if (!scored.length) continue;
    const failed = scored.filter((a) => a.outcome === "fail").map((a) => a.id);
    check(`Ask ${ASK_CLASS_NAMES[cls]} scenarios${failed.length ? ` (failed: ${failed.join(", ")})` : ""}`, (scored.length - failed.length) / scored.length, floors.ask[cls]);
  }
  return report;
}
