import { z } from "zod";

/**
 * D-526. A real bid's own floors (`extraction_cases` in `evals/floors.json`), held in place of the shared
 * extraction floors. A live recording is a new sample, and on a small case one label moves a metric by
 * several points, so each metric carries a margin: the larger of one label in that metric's own count and
 * the spread measured over repeated recordings at one prompt. A floor sits a margin under the lowest
 * measured score, rises only when a run beats it by more than the margin, and never falls without a
 * written reason in its history.
 */

export const CASE_METRICS = ["recall", "mandatory_recall", "form_recall", "precision", "exact_match"] as const;
export type CaseMetric = (typeof CASE_METRICS)[number];
export type MetricScores = Partial<Record<CaseMetric, number | null>>;

/** What one label (or, for precision, one row) is out of, per metric. */
const COUNT_OF: Record<CaseMetric, keyof CaseCounts> = { recall: "all", mandatory_recall: "mandatory", form_recall: "forms", precision: "rows", exact_match: "exact" };

const share = z.number().min(0).max(1);
const count = z.number().int().min(0);

export const CaseCountsSchema = z.strictObject({
  /** Labels (recall), mandatory labels, form labels, labels the exact match reads. Fixed by the case's labels.json. */
  all: count,
  mandatory: count,
  forms: count,
  exact: count,
  /** Rows written, the precision denominator: varies run to run, so the fewest measured. */
  rows: count,
});
export type CaseCounts = z.infer<typeof CaseCountsSchema>;

const EntrySchema = z.strictObject({
  at: z.string(),
  recall: share.optional(),
  mandatory_recall: share.optional(),
  form_recall: share.optional(),
  precision: share.optional(),
  exact_match: share.optional(),
  /** Required on an entry that lowers any metric below an earlier entry. */
  lowered_because: z.string().min(1).optional(),
});
export type FloorEntry = z.infer<typeof EntrySchema>;

export const CaseFloorsSchema = z.strictObject({
  counts: CaseCountsSchema,
  /** Highest minus lowest score over the repeated recordings, per metric. */
  spread: z.strictObject({ recall: share, mandatory_recall: share, form_recall: share, precision: share, exact_match: share }).partial(),
  /** Oldest first; the last entry holds the floors in force. */
  history: z.array(EntrySchema).min(1),
});
export type CaseFloors = z.infer<typeof CaseFloorsSchema>;

/** Floats from shares: a run equal to its floor must pass. */
const EPS = 1e-9;
/** Floors are written to 4 places, rounded down so a written floor is never above the computed one. */
const down4 = (x: number) => Math.max(0, Math.floor(x * 10_000 + EPS) / 10_000);

/** One label in this metric's own count, or the measured spread, whichever is larger. Null when nothing is counted. */
export function marginOf(counts: CaseCounts, spread: CaseFloors["spread"], m: CaseMetric): number | null {
  const n = counts[COUNT_OF[m]];
  if (!n) return null;
  return Math.max(1 / n, spread[m] ?? 0);
}

export const currentFloors = (c: CaseFloors): FloorEntry => c.history[c.history.length - 1];

/** How a floor reads in a message: what one label is worth here. */
export const unitWords = (counts: CaseCounts, m: CaseMetric) => {
  const n = counts[COUNT_OF[m]];
  return `one ${m === "precision" ? "row" : "label"} is ${Math.round(100 / n)} points of ${n}`;
};

/**
 * Floors from repeated recordings at one prompt: per metric, the lowest score less the margin, where the
 * margin counts the spread across the recordings. A metric any recording could not score (no labels of
 * that kind, no PDF) gets no floor.
 */
export function measuredFloors(samples: MetricScores[], counts: CaseCounts, at: string): CaseFloors {
  if (!samples.length) throw new Error("Floors need at least one recording.");
  const spread: CaseFloors["spread"] = {};
  const entry: FloorEntry = { at };
  for (const m of CASE_METRICS) {
    const values = samples.map((s) => s[m]);
    if (values.some((v) => v === null || v === undefined)) continue;
    const xs = values as number[];
    spread[m] = Math.round((Math.max(...xs) - Math.min(...xs)) * 10_000) / 10_000;
    const margin = marginOf(counts, spread, m);
    if (margin === null) continue;
    entry[m] = down4(Math.min(...xs) - margin);
  }
  return { counts, spread, history: [entry] };
}

/**
 * The ratchet. A floor rises only when a run beats it by more than its margin, and then to the run less
 * the margin; it never falls. Returns the same object when nothing rises.
 */
export function ratchet(c: CaseFloors, run: MetricScores, at: string): CaseFloors {
  const now = currentFloors(c);
  const next: FloorEntry = { ...now, at };
  delete next.lowered_because;
  let raised = false;
  for (const m of CASE_METRICS) {
    const floor = now[m];
    const value = run[m];
    const margin = marginOf(c.counts, c.spread, m);
    if (floor === undefined || value === null || value === undefined || margin === null) continue;
    // The run less its margin, as a floor would be written: above the floor in force only when the run beat it by more than the margin.
    const candidate = down4(value - margin);
    if (candidate > floor + EPS) {
      next[m] = candidate;
      raised = true;
    }
  }
  return raised ? { ...c, history: [...c.history, next] } : c;
}

/**
 * Every entry that lowers a metric, or drops it, without a written reason. An entry with `lowered_because`
 * resets the bar: later entries are read against it, so the ratchet's raises after an accepted lowering pass.
 */
export function unexplainedLowerings(c: CaseFloors): Array<{ metric: CaseMetric; at: string; from: number; to: number | null }> {
  const out: Array<{ metric: CaseMetric; at: string; from: number; to: number | null }> = [];
  const best: Partial<Record<CaseMetric, number>> = {};
  for (const e of c.history) {
    for (const m of CASE_METRICS) {
      const v = e[m];
      const before = best[m];
      if (e.lowered_because) {
        if (v === undefined) delete best[m];
        else best[m] = v;
        continue;
      }
      if (v === undefined) {
        if (before !== undefined) out.push({ metric: m, at: e.at, from: before, to: null });
        continue;
      }
      if (before !== undefined && v < before - EPS) out.push({ metric: m, at: e.at, from: before, to: v });
      best[m] = Math.max(before ?? v, v);
    }
  }
  return out;
}

/**
 * A case measured again: its new floors as the next history entry. When that entry would lower or drop a floor
 * the gate holds, it needs a reason; without one the result names what would go down and writes nothing.
 */
export function remeasured(before: CaseFloors, fresh: CaseFloors, because: string | undefined): { ok: true; floors: CaseFloors } | { ok: false; lowered: CaseMetric[] } {
  const plain: CaseFloors = { counts: fresh.counts, spread: fresh.spread, history: [...before.history, currentFloors(fresh)] };
  const lowered = [...new Set(unexplainedLowerings(plain).map((l) => l.metric))];
  if (!lowered.length) return { ok: true, floors: plain };
  if (!because) return { ok: false, lowered };
  return { ok: true, floors: { ...plain, history: [...before.history, { ...currentFloors(fresh), lowered_because: because }] } };
}

/** Counts that the case's labels fix; rows are left out, as they vary run to run. */
export function countsDiffer(stored: CaseCounts, now: Omit<CaseCounts, "rows">): string[] {
  return (["all", "mandatory", "forms", "exact"] as const).filter((k) => stored[k] !== now[k]).map((k) => `${k} ${stored[k]} -> ${now[k]}`);
}

/**
 * `evals/floors.json` with its `extraction_cases` replaced and every other line kept as written, so a ratchet
 * commit shows only the floors it moved.
 */
export function withCaseFloors(raw: string, cases: Record<string, CaseFloors>): string {
  const block = JSON.stringify(cases, null, 2).replace(/\n/g, "\n  ");
  const key = '"extraction_cases":';
  const at = raw.indexOf(key);
  if (at >= 0) {
    const open = raw.indexOf("{", at);
    // Braces inside a string (a lowered_because note) are not structure.
    let depth = 0;
    let inString = false;
    for (let i = open; i < raw.length; i++) {
      const ch = raw[i];
      if (inString) {
        if (ch === "\\") i++;
        else if (ch === '"') inString = false;
      } else if (ch === '"') inString = true;
      else if (ch === "{") depth++;
      else if (ch === "}" && --depth === 0) return `${raw.slice(0, open)}${block}${raw.slice(i + 1)}`;
    }
    throw new Error("evals/floors.json: extraction_cases is not closed.");
  }
  const line = raw.match(/\n(\s*)"extraction":[^\n]*\n/);
  if (!line || line.index === undefined) throw new Error('evals/floors.json: no "extraction" line to place extraction_cases after.');
  const end = line.index + line[0].length;
  return `${raw.slice(0, end)}${line[1]}${key} ${block},\n${raw.slice(end)}`;
}
