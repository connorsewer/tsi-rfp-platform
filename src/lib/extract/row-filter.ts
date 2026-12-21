import { listedGate } from "@/lib/extract/gateable";
import type { RequirementView } from "@/lib/extract/requirements-view";
import type { QuestionExpert } from "@/lib/write/experts";
import { OWNABLE_KINDS } from "@/lib/write/ownable";

/**
 * The Requirements page's filters as one pure rule, so the list, the counts and the Plan page's views (D-523) read the
 * same thing. Every value is a URL parameter the page already has; the views are presets over them, never lists of their own.
 */

/** D-297: whose gate a row is. */
export const GATE_ORIGINS = ["signet", "person", "taken_off", "none"] as const;
export type GateOrigin = (typeof GATE_ORIGINS)[number];
export const gateOrigin = (r: Pick<RequirementView, "gate">): GateOrigin => (!r.gate ? "none" : r.gate.disposition === "not_a_gate" ? "taken_off" : r.gate.made_by ? "person" : "signet");

/**
 * D-578: an open gate nobody has sent yet: undecided, with no expert or department asked on it (a withdrawn ask is not
 * listed, so it counts as not sent again). Marking a gate and sending it are separate, so every gate can be marked first and sent together.
 */
export const notSent = (g: Pick<NonNullable<RequirementView["gate"]>, "disposition" | "decided_by" | "experts"> | null | undefined): boolean =>
  !!g && g.disposition === "unresolved" && !g.decided_by && g.experts.length === 0;

/** The Gate filter's values: whose gate a row is, and (D-578) the open gates not sent yet. */
export const GATE_FILTERS = [...GATE_ORIGINS, "not_sent"] as const;
export type GateFilter = (typeof GATE_FILTERS)[number];

/** A row the Gates filter lists and counts: a person who settled it as not a gate took it off that list. */
export const isGate = (r: Pick<RequirementView, "gate">) => listedGate(r.gate?.disposition);

/** The Writer and File filters' value for the rows with none. */
export const NO_OWNER = "none";
export const NO_FILE = "none";
/** The File menus' name for rows that came from no one file: added by hand, or citing several (`row-file.ts`). */
export const NO_FILE_WORDS = "Added by hand";

/** D-509: an expert as a filter value: "person:<id>", "department:<id>" or "none". */
export const expertValue = (e: QuestionExpert | null): string => (!e ? "" : e.kind === "none" ? "none" : `${e.kind}:${e.id}`);

/** D-509: a row's Expert filter value: who a person chose, "none", or "suggested" while nobody chose. */
export function expertKey(r: Pick<RequirementView, "kind" | "expert">): string | null {
  if (!OWNABLE_KINDS.includes(r.kind)) return null;
  if (!r.expert || r.expert.suggested) return "suggested";
  return expertValue(r.expert);
}

/** Checks a row waits on: "differ" the two reads disagree on its kind; "words" its scanned words wait on a person; "unsure" either (D-523). */
export const CHECKS = ["differ", "words", "unsure"] as const;
export type Check = (typeof CHECKS)[number];

/** D-523: a reading doubt: the two reads disagree on the row's kind, or its scanned words wait on a check. */
export const unsure = (r: Pick<RequirementView, "reads_differ" | "scan">) => !!r.reads_differ || !!r.scan?.open;

const passes = (r: RequirementView, c: Check) => (c === "words" ? !!r.scan?.open : c === "differ" ? !!r.reads_differ : unsure(r));

/** The filters a list shows, as the URL holds them; null or empty is Any. */
export interface Facets {
  gates?: boolean;
  kind?: string | null;
  mandatory?: string | null;
  library?: string | null;
  check?: Check | null;
  file?: string | null;
  owner?: string | null;
  expert?: string | null;
  words?: "changed" | "not_changed" | null;
  gate?: GateFilter | null;
  q?: string | null;
}

/** Whether a row shows under these filters. Find also matches the subject area's words (`categoryWord`, the page's label for it). */
export function rowMatches(r: RequirementView, f: Facets, categoryWord: (category: string) => string = (c) => c): boolean {
  const words = (f.q ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  return (
    (!f.gates || isGate(r)) &&
    (!f.kind || r.kind === f.kind) &&
    (!f.mandatory || r.mandatory === f.mandatory) &&
    (!f.library || r.library?.level === f.library) &&
    (!f.check || passes(r, f.check)) &&
    (!f.file || (f.file === NO_FILE ? !r.file : r.file === f.file)) &&
    (!f.owner || (f.owner === NO_OWNER ? !r.owner : r.owner?.id === f.owner)) &&
    (!f.expert || expertKey(r) === f.expert) &&
    (!f.words || (f.words === "changed") === !!r.words) &&
    (!f.gate || (f.gate === "not_sent" ? notSent(r.gate) : gateOrigin(r) === f.gate)) &&
    words.every((w) => `${r.label} ${r.text} ${r.category} ${categoryWord(r.category)}`.toLowerCase().includes(w))
  );
}

/**
 * D-523: the Plan page's views, from the Nov 11 walk. Each is the filters it sets, and "By expert" also groups the rows
 * by expert as the list draws them. "By document" is every row in the RFP's order: no filter at all.
 */
export const PLAN_VIEWS = ["document", "unsure", "expert", "no_writer"] as const;
export type PlanView = (typeof PLAN_VIEWS)[number];
export const PLAN_VIEW_WORDS: Record<PlanView, string> = { document: "By document", unsure: "Unsure", expert: "By expert", no_writer: "No writer" };
const PRESETS: Record<PlanView, { facets: Facets; group: "expert" | null }> = {
  document: { facets: {}, group: null },
  unsure: { facets: { check: "unsure" }, group: null },
  expert: { facets: {}, group: "expert" },
  no_writer: { facets: { kind: "question", owner: NO_OWNER }, group: null },
};

/** The filters and grouping a view sets; every other filter goes back to Any. */
export const planPreset = (v: PlanView) => PRESETS[v];

/** The view the filters show now, or null when they are a combination no view sets. */
export function planViewOf(f: Facets, group: "expert" | null): PlanView | null {
  const set = (x: Facets) => Object.entries(x).filter(([, v]) => v !== null && v !== undefined && v !== "" && v !== false);
  const now = JSON.stringify(set(f).sort());
  return PLAN_VIEWS.find((v) => PRESETS[v].group === group && JSON.stringify(set(PRESETS[v].facets).sort()) === now) ?? null;
}

/** How many rows each view shows: the same rule the list filters with. */
export function planCounts(rows: readonly RequirementView[]): Record<PlanView, number> {
  return Object.fromEntries(PLAN_VIEWS.map((v) => [v, rows.filter((r) => rowMatches(r, PRESETS[v].facets)).length])) as Record<PlanView, number>;
}

/**
 * D-523 By expert: the rows grouped by who each goes to. A person's choice first, A to Z; then Signet's suggestion where
 * nobody chose, A to Z, said as suggested; then rows with no one chosen or suggested; then rows that take no expert.
 * Each group keeps the list's order.
 */
export function byExpert<R extends RequirementView>(rows: readonly R[], labelOf: (r: R) => string): Array<{ key: string; label: string; rows: R[] }> {
  const groups = new Map<string, { key: string; label: string; rows: R[]; rank: number }>();
  for (const r of rows) {
    const k = expertKey(r);
    const suggested = k === "suggested" && r.expert ? `suggested:${expertValue(r.expert)}` : null;
    const key = suggested ?? k ?? "";
    const rank = k === null ? 3 : suggested ? 1 : k === "suggested" ? 2 : 0;
    const label = rank === 3 ? "No expert needed" : rank === 2 ? "Not chosen yet" : rank === 1 ? `${labelOf(r)}, suggested` : labelOf(r);
    const g = groups.get(key) ?? { key, label, rows: [], rank };
    g.rows.push(r);
    groups.set(key, g);
  }
  return [...groups.values()].sort((a, b) => a.rank - b.rank || a.label.localeCompare(b.label)).map(({ key, label, rows }) => ({ key, label, rows }));
}
