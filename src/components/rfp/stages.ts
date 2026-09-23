/**
 * WO-UI-04. IA.md migration rule: Wave 1 keeps every route and maps the existing
 * tab segments onto the five stages. Wave 2 moves folders (WO-UI-21).
 */

export type StageKey = "package" | "decide" | "write" | "submit" | "activity";

export interface SubView {
  /** Path under /rfps/[id]/ */
  path: string;
  label: string;
}

export interface Stage {
  key: StageKey;
  label: string;
  /** First route segments that light this stage. */
  segments: string[];
  sub: SubView[];
}

export const STAGES: Stage[] = [
  {
    key: "package",
    label: "Package",
    segments: ["package", "extraction", "requirements"],
    sub: [
      { path: "package", label: "Files" },
      { path: "extraction", label: "Fields" },
      { path: "requirements", label: "Requirements" },
    ],
  },
  {
    key: "decide",
    label: "Decide",
    segments: ["decision", "plan"],
    sub: [
      { path: "decision", label: "Decision" },
      { path: "plan", label: "Plan" },
    ],
  },
  {
    key: "write",
    label: "Write",
    segments: ["drafting", "review"],
    sub: [
      { path: "drafting", label: "Answers" },
      { path: "review", label: "SME questions" },
      { path: "drafting/library", label: "Library used" },
      { path: "drafting/registry", label: "Facts registry" },
    ],
  },
  {
    key: "submit",
    label: "Submit",
    segments: ["export", "submission"],
    sub: [
      { path: "export", label: "Export" },
      { path: "submission", label: "Checklist" },
      { path: "submission/debrief", label: "Debrief" },
    ],
  },
  { key: "activity", label: "Activity", segments: ["timeline"], sub: [] },
];

/** Segments after `/rfps/[id]/`, e.g. ["drafting", "registry"]. */
export function locate(rest: string[]): { stage: Stage; sub: SubView | null } {
  const first = rest[0] ?? "package";
  const stage = STAGES.find((s) => s.segments.includes(first)) ?? STAGES[0];
  const joined = rest.join("/");
  // Longest matching sub path wins, so drafting/registry beats drafting.
  const sub = [...stage.sub].sort((a, b) => b.path.length - a.path.length).find((v) => joined === v.path || joined.startsWith(`${v.path}/`)) ?? null;
  return { stage, sub };
}

export interface StageFacts {
  attested: boolean;
  extracted: boolean;
  hasDecision: boolean;
  hasTier: boolean;
  questions: number;
  approved: number;
}

/** Progress text on each stage label (shell.md StageBar). Stages never lock. */
export function stageProgress(key: StageKey, f: StageFacts): { done: boolean; text: string | null } {
  switch (key) {
    case "package":
      return { done: f.attested && f.extracted, text: null };
    case "decide":
      return { done: f.hasDecision && f.hasTier, text: null };
    case "write":
      return f.questions > 0 ? { done: f.approved === f.questions, text: `${f.approved} of ${f.questions} approved` } : { done: false, text: null };
    default:
      return { done: false, text: null };
  }
}

/** Where `/rfps/[id]` lands: the stage that holds the next act. */
export function nextStagePath(f: StageFacts): string {
  if (!f.attested || !f.extracted) return "package";
  if (!f.hasDecision || !f.hasTier) return "decision";
  if (f.questions === 0 || f.approved < f.questions) return "drafting";
  return "export";
}
