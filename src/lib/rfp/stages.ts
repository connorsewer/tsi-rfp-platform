/**
 * WO-UI-04, reworked by the flow review: the stage bar names Nikki's own stages.
 * Routes are unchanged; each stage groups the existing tab routes as its sub-views.
 * Sourcing lives on Intake, before an RFP exists, so the bar starts at Triage.
 */

import type { RfpLifecycleState } from "@/lib/domain/enums";
import { CLOSED_STATES } from "./lifecycle";

export type StageKey = "triage" | "plan" | "draft" | "review" | "submit" | "debrief";

export interface SubView {
  /** Path under /rfps/[id]/, optionally with a query that tells it apart ("review?view=packets"). */
  path: string;
  label: string;
  /** Shown only while the RFP has it, or while it is on screen: D-298's compliance matrix, which most RFPs don't carry. */
  only?: "matrix";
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
    about: "Read the files, check the requirements and gates, and decide whether to pursue",
    // Triage's own work, in the order Nikki does it. The routes are unchanged.
    sub: [
      { path: "package", label: "Files and checks" },
      { path: "requirements", label: "Requirements" },
      { path: "extraction", label: "Fields" },
      { path: "decision", label: "Decision" },
    ],
  },
  { key: "plan", label: "Plan & assign", about: "Kick-off, the plan, who owns what, and the questions to ask the buyer",
    sub: [
      { path: "plan", label: "Plan" },
      // D-251: what TSI asked the buyer and what came back, beside the questions deadline the plan shows.
      { path: "qa", label: "Buyer Q&A" },
    ],
  },
  {
    key: "draft",
    label: "Draft",
    about: "Write every answer from the library and shape the branded proposal",
    sub: [
      { path: "drafting", label: "Answers" },
      // Writer view W1: the whole proposal as one page in the buyer's reading order.
      { path: "drafting/document", label: "Document" },
      { path: "drafting/library", label: "Library used" },
      { path: "drafting/registry", label: "Facts registry" },
      // D-177: the whole package in Nikki's branded template, from the day drafting starts.
      { path: "drafting/proposal", label: "Proposal" },
      // D-298: the compliance matrix, once it is switched on (Draft › Compliance matrix, D-332).
      { path: "drafting/matrix", label: "Compliance matrix", only: "matrix" },
    ],
  },
  {
    key: "review",
    label: "Review",
    about: "Approve answers, get experts' confirmations, and sign off final QA",
    sub: [
      // Its own view of the answers waiting for approval, so a filter change keeps Review lit.
      { path: "review/approve", label: "To approve" },
      // One row for Review.
      { path: "review", label: "Expert questions" },
      { path: "review?view=packets", label: "Reviewer packets" },
      // Final QA is the last read of the whole response, so it closes Review.
      { path: "review/final-qa", label: "Final QA" },
    ],
  },
  {
    key: "submit",
    label: "Submit",
    about: "Export the files, add the exhibits, authorize and record the receipt",
    sub: [
      // D-251: every file that leaves the app is on Export; the exhibits go in with it; the checklist closes Submit.
      { path: "export", label: "Export" },
      { path: "exhibits", label: "Exhibits" },
      { path: "submission", label: "Checklist" },
    ],
  },
  { key: "debrief", label: "Debrief", about: "Record the outcome and what to reuse next time", sub: [{ path: "submission/debrief", label: "Debrief" }] },
];

/** Activity sits beside the stages, not among them: it is the record, not a step. */
export const ACTIVITY_PATH = "timeline";

/** D-193: the Overview sits left of the stages. Like Activity it is a reading of the record, not a step. */
export const OVERVIEW_PATH = "overview";

/**
 * The header's "The RFP" drawer is a quick look at the package, its fields, its requirements and
 * the buyer's Q&A. Their full views are stage views now (Triage, and Buyer Q&A under Plan & assign).
 */
export const RFP_VIEWS: SubView[] = ["package", "extraction", "requirements", "qa"].map((path) => STAGES.flatMap((s) => s.sub).find((v) => v.path === path)!);

/**
 * Segments after `/rfps/[id]/` (and the query) to the stage and sub-view on screen. The longest
 * matching path wins, so drafting/registry beats drafting, review/approve beats review and
 * submission/debrief beats submission. Every view sits under a stage; only the Overview and Activity sit apart.
 */
export function locate(rest: string[], search = ""): { stage: Stage | null; sub: SubView | null } {
  const joined = rest.length ? rest.join("/") : "decision";
  for (const apart of [ACTIVITY_PATH, OVERVIEW_PATH]) if (joined === apart || joined.startsWith(`${apart}/`)) return { stage: null, sub: null };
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

/**
 * The one idea of "the stage an RFP is in". The lifecycle state decides it everywhere: the RFPs
 * list pill, Today, the landing and the stage bar's dot. A recorded pursue moves the RFP to Plan & assign, where
 * the tier and plan are confirmed. A no-pursue ends at Triage; any other closed RFP sits at Debrief.
 */
export function stageOfState(state: RfpLifecycleState | string | null | undefined): StageKey {
  switch (state) {
    case "pursue_approved":
    case "tier_assigned":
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
      return "debrief";
    default:
      return "triage";
  }
}

export function stageLabel(key: StageKey): string {
  return STAGES.find((s) => s.key === key)!.label;
}

export interface StageFacts {
  /** The RFP's lifecycle state: what says which stage it is in. */
  state: RfpLifecycleState | string;
  /** D-520: a pursue waits on the Triage checks (`pursueWaitsOnTriage`): only with the switch turned back and the checks not on the record. */
  triageWaits: boolean;
  extracted: boolean;
  hasDecision: boolean;
  hasTier: boolean;
  questions: number;
  /** Questions with any draft, or with their slot filled. */
  drafted: number;
  /** D-480: questions done, a written answer a person approved or a slot filled (lib/review/question-done.ts). */
  done: number;
  /** Written answers a person approved. */
  approved: number;
  /** Written answers drafted and waiting for a person's approval. */
  toApprove: number;
  /** A receipt is on the record. */
  submitted: boolean;
  /** An outcome is on the record. */
  hasOutcome: boolean;
  /** Someone owns the RFP: Plan & assign's own act ("Assign a deal owner and lead") is done. */
  hasOwner: boolean;
}

/** The stage the RFP is in, from its lifecycle state: the dot, the landing and Today all read this. */
export function currentStage(f: StageFacts): StageKey {
  return stageOfState(f.state);
}

const indexOf = (key: StageKey) => STAGES.findIndex((s) => s.key === key);

/**
 * The acts a stage owns that can still wait after the RFP has moved past it, while the RFP is open: Plan &
 * assign's owner, as Today's "Assign a deal owner and lead" asks for it. A closed RFP's stages are history.
 */
function openBehind(key: StageKey, f: StageFacts): number {
  if (CLOSED_STATES.has(f.state)) return 0;
  return key === "plan" && !f.hasOwner ? 1 : 0;
}

/**
 * Done mark and progress text on each stage label (shell.md StageBar). Stages never lock. A stage before the one
 * the RFP is in is done unless its own act still waits (D-200): then it keeps the ring and says how many are
 * open. Debrief is done once an outcome is on the record. The text counts what is left.
 */
export function stageProgress(key: StageKey, f: StageFacts): { done: boolean; text: string | null } {
  const open = indexOf(key) < indexOf(currentStage(f)) ? openBehind(key, f) : 0;
  const done = (indexOf(key) < indexOf(currentStage(f)) && open === 0) || (key === "debrief" && f.hasOutcome);
  if (open > 0) return { done, text: `${open} open` };
  switch (key) {
    case "draft":
      return { done, text: f.questions > 0 && f.drafted < f.questions ? `${f.drafted} of ${f.questions}` : null };
    case "review":
      // The count is what To approve shows: drafts still waiting on approval.
      return { done, text: f.toApprove > 0 ? `${f.toApprove} to approve` : null };
    default:
      return { done, text: null };
  }
}

/**
 * Where `/rfps/[id]` lands: the first useful view of the stage the RFP is in, never an earlier
 * stage's leftover. The landing page may follow an act instead, when that act belongs to this same stage.
 */
export function nextStagePath(f: StageFacts): string {
  switch (currentStage(f)) {
    case "triage":
      if (f.state === "no_pursue_closed") return "decision";
      // Unread files land on Files. D-151 with D-520: the Triage checks hold the landing there until a decision only while a pursue waits on them.
      return !f.extracted || (f.triageWaits && !f.hasDecision) ? "package" : "decision";
    case "plan":
      return "plan";
    case "draft":
      return "drafting";
    case "review":
      return f.done < f.questions ? "review/approve" : "review/final-qa";
    case "submit":
      return "submission";
    case "debrief":
      return "submission/debrief";
  }
}

/** Where a writer opens an RFP: the Document, at their first open answer (`#start`, see DocumentView). */
export const DOCUMENT_START = "drafting/document#start";

export interface Lens {
  /** Path under /rfps/[id]/ to land on, or null to land on the stage the RFP is in (acts first, as today). */
  landing: string | null;
  /** Stages that read as background for this role: done work, one click away. */
  background: StageKey[];
}

/**
 * Writer view: role decides where you land and what reads as background. It never hides a view.
 * A writer lands on the Document once the RFP has questions and is in Draft or Review; before then, and for
 * super admins and viewers, the landing is the stage the RFP is in.
 */
export function lensFor(role: string, f: StageFacts): Lens {
  const stage = currentStage(f);
  if (role !== "writer" || f.questions === 0 || (stage !== "draft" && stage !== "review")) return { landing: null, background: [] };
  return { landing: DOCUMENT_START, background: ["triage", "plan"] };
}
