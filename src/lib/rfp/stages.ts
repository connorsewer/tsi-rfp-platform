/**
 * WO-UI-04, reworked by the flow review: the stage bar names Nikki's own stages.
 * Routes are unchanged; each stage groups the existing tab routes as its sub-views.
 * Sourcing lives on Intake, before an RFP exists, so the bar starts at Triage.
 */

import type { RfpLifecycleState } from "@/lib/domain/enums";
import { CLOSED_STATES } from "./lifecycle";
import { isBidStep, isTeamView } from "@/lib/shell/team-features";

export type StageKey = "triage" | "plan" | "draft" | "review" | "submit" | "debrief";

export interface SubView {
  /** Path under /rfps/[id]/, optionally with a query that tells it apart ("review?view=packets"). */
  path: string;
  label: string;
  /** D-516: the Lite tab this view lights. Every view has one, so the two bars read one table. */
  lite: LiteTabKey;
  /** Shown only while the RFP has it, or while it is on screen: D-298's compliance matrix, which most RFPs don't carry. */
  only?: "matrix";
  /** D-531: lights its Lite tab but sits in no Lite views row, reached another way (Overview through Full, Activity from Start's foot). */
  offRow?: true;
  /** Its name in Lite's More views, where the plain label would repeat its tab's name ("Plan" under Plan). */
  liteLabel?: string;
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
      { path: "package", label: "Files and checks", lite: "start" },
      { path: "requirements", label: "Requirements", lite: "start" },
      { path: "extraction", label: "Fields", lite: "start" },
      { path: "decision", label: "Decision", lite: "decide" },
    ],
  },
  { key: "plan", label: "Plan & assign", about: "Kick-off, the plan, who owns what, and the questions to ask the buyer",
    sub: [
      { path: "plan", label: "Plan", lite: "start", liteLabel: "Kick-off and owners" },
      // D-251: what TSI asked the buyer and what came back, beside the questions deadline the plan shows.
      { path: "qa", label: "Buyer Q&A", lite: "start" },
    ],
  },
  {
    key: "draft",
    label: "Draft",
    about: "Write every answer from the library and shape the branded proposal",
    sub: [
      { path: "drafting", label: "Answers", lite: "draft" },
      { path: "review/approve", label: "To approve", lite: "draft" },
      // Writer view W1: the whole proposal as one page in the buyer's reading order.
      { path: "drafting/document", label: "Document", lite: "draft" },
      { path: "drafting/library", label: "Library used", lite: "draft" },
      { path: "drafting/registry", label: "Facts registry", lite: "draft" },
      // D-177: the whole package in Nikki's branded template, from the day drafting starts.
      { path: "drafting/proposal", label: "Proposal", lite: "draft" },
      // D-298: the compliance matrix, once it is switched on (Draft › Compliance matrix, D-332).
      { path: "drafting/matrix", label: "Compliance matrix", only: "matrix", lite: "draft" },
    ],
  },
  {
    key: "review",
    label: "Review",
    about: "Get experts' confirmations and sign off final QA",
    sub: [
      // One row for Review.
      { path: "review", label: "Expert questions", lite: "signoff" },
      { path: "review?view=packets", label: "Reviewer packets", lite: "signoff" },
      // Final QA is the last read of the whole response, so it closes Review.
      { path: "review/final-qa", label: "Final QA", lite: "send" },
    ],
  },
  {
    key: "submit",
    label: "Submit",
    about: "Export the files, add the exhibits, authorize and record the receipt",
    sub: [
      // D-251: every file that leaves the app is on Export; the exhibits go in with it; the checklist closes Submit.
      { path: "export", label: "Export", lite: "send" },
      { path: "exhibits", label: "Exhibits", lite: "send" },
      { path: "submission", label: "Checklist", lite: "send" },
    ],
  },
  { key: "debrief", label: "Debrief", about: "Record the outcome and what to reuse next time", sub: [{ path: "submission/debrief", label: "Debrief", lite: "send" }] },
];

/** Where a hidden stage's RFP reads as being: its work moved to Draft (Plan, approving) or to Submit (the outcome). */
const FOLD: Partial<Record<StageKey, StageKey>> = { plan: "draft", review: "draft", debrief: "submit" };

/** D-619. The stages that show: with the switch off a folded stage goes, its bid steps (D-545) ending the stage it folds to (D-636). */
export function shownStages(team: boolean): Stage[] {
  if (team) return STAGES;
  const kept = (s: Stage) => s.sub.filter((v) => !isTeamView(v.path) || isBidStep(v.path));
  const folded = (key: StageKey) => STAGES.filter((f) => FOLD[f.key] === key).flatMap(kept);
  return STAGES.filter((s) => !FOLD[s.key]).map((s) => ({ ...s, sub: [...kept(s), ...folded(s.key)] })).filter((s) => s.sub.length > 0);
}

/** Where the RFP's stage sits among the stages shown: its fold target, else the nearest earlier shown stage. */
export function shownStageIndex(stages: Stage[], key: StageKey): number {
  const at = (k: StageKey) => stages.findIndex((s) => s.key === k);
  if (at(key) >= 0) return at(key);
  const fold = FOLD[key];
  if (fold && at(fold) >= 0) return at(fold);
  const earlier = stages.findLastIndex((s) => indexOf(s.key) < indexOf(key));
  return Math.max(earlier, 0);
}

/** D-619. The stage an RFP reads as in words, by the same rule as the bar's dot. Rules use `stageOfState`. */
export function shownStageKey(key: StageKey, team: boolean): StageKey {
  const stages = shownStages(team);
  return stages[shownStageIndex(stages, key)].key;
}
export const shownStageOf = (state: RfpLifecycleState | string | null | undefined, team: boolean): StageKey => shownStageKey(stageOfState(state), team);

/** Activity sits beside the stages, not among them: it is the record, not a step. */
export const ACTIVITY_PATH = "timeline";

/** D-193: the Overview sits left of the stages. Like Activity it is a reading of the record, not a step. */
export const OVERVIEW_PATH = "overview";

/** D-531: Lite's Start page. Like the Overview it sits apart from the stages; D-650: Full's bar lights the Overview on it. */
export const START_PATH = "start";

/**
 * The header's "The RFP" drawer is a quick look at the package, its fields, its requirements and
 * the buyer's Q&A. Their full views are stage views now (Triage, and Buyer Q&A under Plan & assign).
 */
export const RFP_VIEWS: SubView[] = ["package", "extraction", "requirements", "qa"].map((path) => STAGES.flatMap((s) => s.sub).find((v) => v.path === path)!);

/**
 * Segments after `/rfps/[id]/` (and the query) to the view on screen and the stage shown holding it (D-636). The longest
 * matching path wins (drafting/registry beats drafting). Every view sits under a stage; Overview, Start and Activity sit apart.
 */
export function locate(rest: string[], search = "", team = true): { stage: Stage | null; sub: SubView | null } {
  const joined = rest.length ? rest.join("/") : "decision";
  for (const apart of [ACTIVITY_PATH, OVERVIEW_PATH, START_PATH]) if (joined === apart || joined.startsWith(`${apart}/`)) return { stage: null, sub: null };
  const best = bestView(joined, search);
  const stage = best && (shownStages(team).find((s) => s.sub.includes(best)) ?? STAGES.find((s) => s.sub.includes(best))!);
  return best ? { stage, sub: best } : { stage: STAGES[0], sub: null };
}

export function viewWhere(rfp_id: string, href: string, team: boolean): string | null {
  const root = `/rfps/${rfp_id}`;
  const rest = href.startsWith(root) ? href.slice(root.length) : null;
  if (rest === null || (rest && !"/?#".includes(rest[0]))) return null;
  const [path, search = ""] = rest.replace(/^\//, "").split("#")[0].split("?");
  if (!path) return "the RFP";
  const apart = APART_VIEWS.find((v) => path === v.path || path.startsWith(`${v.path}/`));
  return apart?.label ?? locate(path.split("/"), search, team).sub?.label ?? null;
}

export const openWords = (where: string | null, href: string): string => (where ? `Open ${where}` : href.startsWith("/today") ? "Open on Today" : "Open it");

/** The view a path and query open: the longest matching path wins, and a view's own query breaks a tie. */
function bestView(joined: string, search: string): SubView | null {
  const q = new URLSearchParams(search);
  let best: { sub: SubView; score: number } | null = null;
  for (const sub of [...STAGES.flatMap((s) => s.sub), ...APART_VIEWS]) {
    const [path, query] = sub.path.split("?");
    if (!(joined === path || joined.startsWith(`${path}/`))) continue;
    if (query && [...new URLSearchParams(query)].some(([k, v]) => q.get(k) !== v)) continue;
    const score = path.length * 2 + (query ? 1 : 0);
    if (!best || score > best.score) best = { sub, score };
  }
  return best?.sub ?? null;
}

export type LiteTabKey = "start" | "draft" | "signoff" | "send" | "decide";

export interface LiteTab {
  key: LiteTabKey;
  label: string;
  /** The view the tab opens, under /rfps/[id]/. Each Lite screen moves its tab to its own page. */
  path: string;
  /** Go or no-go sits beside the path, never on it. */
  apart?: true;
}

/**
 * D-516: Signet Lite's tabs, in order. Lite is a lens: the same pages, records and acts as Full, with
 * four tabs on the RFP bar instead of six stages (upload-to-draft P2: Plan folds into Start, which lists what needs a
 * person; the Plan views stay under Start in More views). Which view lights which tab is on the view itself
 * (`SubView.lite`); the tab on screen still lists its views until its own page holds that work.
 */
export const LITE_TABS: LiteTab[] = [
  { key: "start", label: "Start", path: START_PATH },
  { key: "draft", label: "Draft", path: "drafting/document" },
  { key: "signoff", label: "Sign-off", path: "review" },
  { key: "send", label: "Submit", path: "export" },
  { key: "decide", label: "Go or no-go", path: "decision", apart: true },
];

/** D-619. The Lite tabs that show: a tab whose own page is a hidden team feature goes. */
export const shownLiteTabs = (team: boolean): LiteTab[] => (team ? LITE_TABS : LITE_TABS.filter((t) => !isTeamView(t.path)));

/** The Overview and Activity sit apart from the stages, but each still lights a Lite tab. */
export const APART_VIEWS: SubView[] = [
  { path: START_PATH, label: "Start", lite: "start" },
  { path: OVERVIEW_PATH, label: "Overview", lite: "start", offRow: true },
  { path: ACTIVITY_PATH, label: "Activity", lite: "start", offRow: true },
];

/** The Lite tab a path lights, and the view on screen. /rfps/[id] itself lights Start, where Lite lands. */
export function locateLiteTab(rest: string[], search = ""): { tab: LiteTab | null; sub: SubView | null } {
  const sub = rest.length ? bestView(rest.join("/"), search) : APART_VIEWS[0];
  return { tab: LITE_TABS.find((p) => p.key === sub?.lite) ?? null, sub };
}

/** The views a Lite tab holds, in Full's order. The breadcrumb reads it; the bar lists them in "More views". */
export function liteTabViews(key: LiteTabKey, team = true): SubView[] {
  return [...APART_VIEWS, ...shownStages(team).flatMap((s) => s.sub)].filter((v) => v.lite === key && !v.offRow);
}

/**
 * Gap review item 1: Lite shows no second row of views. Every other view sits in one "More views" menu, grouped by the
 * Lite tab it lights, so any view is two presses away (open the menu, choose the view). A tab's own page is the tab
 * itself, so it is not listed again; a view that shows only while the RFP has it (the matrix) follows `has`.
 */
export function liteMoreViews(has: { matrix?: boolean } = {}, current?: LiteTabKey, team = true): { tab: LiteTab; views: SubView[] }[] {
  const all = [...APART_VIEWS, ...shownStages(team).flatMap((s) => s.sub)];
  const groups = shownLiteTabs(team).map((tab) => ({
    tab,
    views: all.filter((v) => v.lite === tab.key && v.path !== tab.path && (!v.only || has[v.only])),
  })).filter((g) => g.views.length > 0);
  // The tab on screen comes first, so the menu opens on where the person is.
  return current ? [...groups.filter((g) => g.tab.key === current), ...groups.filter((g) => g.tab.key !== current)] : groups;
}

/** Where /rfps/[id] lands in Lite: Start. */
export const LITE_LANDING = START_PATH;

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
 * open (`behind`). Debrief is done once an outcome is on the record. The text counts what is left.
 */
export function stageProgress(key: StageKey, f: StageFacts, team: boolean): { done: boolean; text: string | null; behind: boolean } {
  const here = indexOf(shownStageKey(currentStage(f), team));
  const open = indexOf(key) < here ? openBehind(key, f) : 0;
  const done = (indexOf(key) < here && open === 0) || (key === "debrief" && f.hasOutcome);
  if (open > 0) return { done, text: `${open} open`, behind: true };
  switch (key) {
    case "draft":
      if (f.questions > 0 && f.drafted < f.questions) return { done, text: `${f.drafted} of ${f.questions}`, behind: false };
      return { done, text: !team && f.toApprove > 0 ? `${f.toApprove} to approve` : null, behind: false };
    case "review":
      // The count is what To approve shows: drafts still waiting on approval.
      return { done, text: f.toApprove > 0 ? `${f.toApprove} to approve` : null, behind: false };
    default:
      return { done, text: null, behind: false };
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
