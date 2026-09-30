/**
 * WO-UI-04, reworked by the flow review (FX-01): the stage bar names Nikki's own stages.
 * Routes are unchanged; each stage groups the existing tab routes as its sub-views.
 * Sourcing lives on Intake, before an RFP exists, so the bar starts at Triage.
 */

import type { RfpLifecycleState } from "@/lib/domain/enums";

export type StageKey = "triage" | "plan" | "draft" | "review" | "submit" | "debrief";

export interface SubView {
  /** Path under /rfps/[id]/, optionally with a query that tells it apart ("drafting?filter=review"). */
  path: string;
  label: string;
}

export interface Stage {
  key: StageKey;
  label: string;
  /** What happens here, in Nikki's words, for the tooltip. */
  about: string;
  sub: SubView[];
}

export const STAGES: Stage[] = [
  {
    key: "triage",
    label: "Triage",
    about: "Decide whether to pursue and at what tier",
    sub: [{ path: "decision", label: "Decision" }],
  },
  { key: "plan", label: "Plan & assign", about: "Kick-off, the plan, and who owns what", sub: [{ path: "plan", label: "Plan" }] },
  {
    key: "draft",
    label: "Draft",
    about: "Write every answer from the library",
    sub: [
      { path: "drafting", label: "Answers" },
      { path: "drafting/library", label: "Library used" },
      { path: "drafting/registry", label: "Facts registry" },
    ],
  },
  {
    key: "review",
    label: "Review",
    about: "Approve answers and get experts' confirmations",
    sub: [
      { path: "drafting?filter=review", label: "To approve" },
      // P1 (audit U3-20): one row for Review; the questions/packets switch used to be a second sub-nav on the page.
      { path: "review", label: "Expert questions" },
      { path: "review?view=packets", label: "Reviewer packets" },
    ],
  },
  {
    key: "submit",
    label: "Submit",
    about: "Final QA, export, authorize and record the receipt",
    sub: [
      { path: "submission", label: "Checklist" },
      { path: "export", label: "Export" },
    ],
  },
  { key: "debrief", label: "Debrief", about: "Record the outcome and what to reuse next time", sub: [{ path: "submission/debrief", label: "Debrief" }] },
];

/** Activity sits beside the stages, not among them: it is the record, not a step. */
export const ACTIVITY_PATH = "timeline";

/**
 * Phase 3 (FX-06): the package, its fields, its requirements and the buyer's Q&A are "The RFP", reference the AI
 * reads unasked, not a step. The header opens them as a drawer; these are their full views.
 */
export const RFP_VIEWS: SubView[] = [
  { path: "package", label: "Files" },
  { path: "extraction", label: "Fields" },
  { path: "requirements", label: "Requirements" },
  // D-102: what TSI asked the buyer and what came back, beside the addenda.
  { path: "qa", label: "Q&A" },
];

const pathOf = (p: string) => p.split("?")[0];

/**
 * Segments after `/rfps/[id]/` (and the query) to the stage and sub-view on screen. The longest
 * matching path wins, so drafting/registry beats drafting and submission/debrief beats submission;
 * Write's "Needs review" filter reads as Review's "To approve".
 */
export function locate(rest: string[], search = ""): { stage: Stage | null; sub: SubView | null } {
  const joined = rest.length ? rest.join("/") : "decision";
  if (joined === ACTIVITY_PATH || joined.startsWith(`${ACTIVITY_PATH}/`)) return { stage: null, sub: null };
  const view = RFP_VIEWS.find((v) => joined === v.path || joined.startsWith(`${v.path}/`));
  if (view) return { stage: null, sub: view };
  const q = new URLSearchParams(search);
  let best: { stage: Stage; sub: SubView; score: number } | null = null;
  for (const stage of STAGES) {
    for (const sub of stage.sub) {
      const [path, query] = sub.path.split("?");
      if (!(joined === path || joined.startsWith(`${path}/`))) continue;
      if (query && [...new URLSearchParams(query)].some(([k, v]) => q.get(k) !== v)) continue;
      const score = path.length * 2 + (query ? 1 : 0);
      if (!best || score > best.score) best = { stage, sub, score };
    }
  }
  return best ? { stage: best.stage, sub: best.sub } : { stage: STAGES[0], sub: null };
}

/** The stage the RFP's lifecycle says it is in; closed RFPs sit at Debrief. */
export function stageOfState(state: RfpLifecycleState | string | null | undefined): StageKey {
  switch (state) {
    case "kickoff_pending":
    case "planning":
      return "plan";
    case "drafting":
      return "draft";
    case "owner_review":
    case "domain_review":
    case "final_qa":
      return "review";
    case "submission_ready":
      return "submit";
    case "submitted":
    case "awaiting_outcome":
    case "won_closed":
    case "lost_closed":
    case "cancelled_closed":
    case "withdrawn_closed":
    case "no_pursue_closed":
      return "debrief";
    default:
      return "triage";
  }
}

export function stageLabel(key: StageKey): string {
  return STAGES.find((s) => s.key === key)!.label;
}

export interface StageFacts {
  attested: boolean;
  extracted: boolean;
  hasDecision: boolean;
  hasTier: boolean;
  questions: number;
  /** Questions with any draft, latest version not withdrawn. */
  drafted: number;
  approved: number;
  /** A person approved the plan. */
  planApproved: boolean;
  /** A receipt is on the record. */
  submitted: boolean;
  /** An outcome is on the record. */
  hasOutcome: boolean;
}

/** Done mark and progress text on each stage label (shell.md StageBar). Stages never lock. */
export function stageProgress(key: StageKey, f: StageFacts): { done: boolean; text: string | null } {
  switch (key) {
    case "triage":
      return { done: f.extracted && f.hasDecision && f.hasTier, text: null };
    case "plan":
      return { done: f.planApproved, text: null };
    case "draft":
      return f.questions > 0 ? { done: f.drafted >= f.questions, text: f.drafted < f.questions ? `${f.drafted} of ${f.questions}` : null } : { done: false, text: null };
    case "review":
      // The count is what the Review list shows: drafts still waiting on approval (audit 2).
      return f.questions > 0 && f.drafted > 0 ? { done: f.approved >= f.questions, text: f.drafted > f.approved ? `${f.drafted - f.approved} to approve` : null } : { done: false, text: null };
    case "submit":
      return { done: f.submitted, text: null };
    case "debrief":
      return { done: f.hasOutcome, text: null };
  }
}

/** Where `/rfps/[id]` lands when no act waits on you: the first stage still open. */
export function nextStagePath(f: StageFacts): string {
  // D-151: the files are read before anyone attests; the Triage checks wait on Files until a decision.
  if (!f.extracted || (!f.attested && !f.hasDecision)) return "package";
  if (!f.hasDecision || !f.hasTier) return "decision";
  if (f.questions === 0 || f.drafted < f.questions) return "drafting";
  if (f.approved < f.questions) return "drafting?filter=review";
  if (!f.submitted) return "submission";
  return "submission/debrief";
}

/** The stage `nextStagePath` lands on, for "you are here" marks; The RFP's views count as Triage. */
export function nextStage(f: StageFacts): StageKey {
  const p = nextStagePath(f);
  return locate(pathOf(p).split("/"), p.split("?")[1] ?? "").stage?.key ?? "triage";
}

