/**
 * Flow review Phase 3 (FX-05): a two-minute first run. It walks one real RFP through Nikki's
 * stages, one short card per page. The param `tour=<step>.<rfpId>` carries it from page to page;
 * `/today?tour=start` picks the sample RFP and begins.
 */

export interface TourStep {
  /** Path with `{rfp}` for the sample RFP; may carry its own query. */
  path: string;
  title: string;
  body: string;
  /** What the step is about on that page; the card rings the first match and sits beside it. */
  anchor: string;
}

export const TOUR_STEPS: TourStep[] = [
  {
    path: "/today",
    title: "Today",
    body: "Everything that needs you, across every RFP, in the order it's due. Pick an item, act on it right here, and the next one comes up. Most days start and end here.",
    anchor: "[data-queue]",
  },
  {
    path: "/rfps",
    title: "RFPs",
    body: "Every bid in one list. Each sits at one of six stages: Triage, Plan & assign, Draft, Review, Submit and Debrief. The same six run across the top of every RFP.",
    anchor: "main table, main [role='table']",
  },
  {
    path: "/rfps/{rfp}/decision",
    title: "The RFP",
    body: "When a package arrives, the AI reads it on its own: the key facts, like deadlines and how to submit, and every requirement. You confirm only what it couldn't settle. It all opens from here, at the top of every stage.",
    anchor: "[data-tour='rfp']",
  },
  {
    path: "/rfps/{rfp}/decision",
    title: "Triage",
    body: "The AI weighs fit, risk and effort, then suggests whether to pursue and at what tier, meaning how much support the bid gets. Gates are requirements that could rule TSI out. A person makes every call.",
    anchor: "[data-stage='triage']",
  },
  {
    path: "/rfps/{rfp}/plan",
    title: "Plan & assign",
    body: "Who owns the bid, who leads it, and who writes each answer. Questions nobody owns show up here, so nothing slips.",
    anchor: "[data-stage='plan']",
  },
  {
    path: "/rfps/{rfp}/drafting",
    title: "Draft",
    body: "Each answer is drafted from the approved library and cites its sources. Draft one at a time or all at once. What the library can't answer goes to an expert.",
    anchor: "[data-stage='draft']",
  },
  {
    path: "/rfps/{rfp}/drafting?filter=review",
    title: "Review",
    body: "Drafts wait here for approval. Checks flag any claim its sources don't support. Questions sent to experts, and their replies, sit next door under SME questions.",
    anchor: "[data-stage='review']",
  },
  {
    path: "/rfps/{rfp}/submission",
    title: "Submit",
    body: "Final checks, the export in the buyer's own format, sign-off and the receipt, in one checklist.",
    anchor: "[data-stage='submit']",
  },
  {
    path: "/rfps/{rfp}/submission/debrief",
    title: "Debrief",
    body: "Record the outcome and mark the answers worth reusing. The library learns from it, so the next similar RFP starts from what won.",
    anchor: "[data-stage='debrief']",
  },
];

export const TOUR_PARAM = "tour";
export const TOUR_START = "/today?tour=start";

export function parseTour(value: string | null): { step: number; rfpId: string } | null {
  const m = value ? /^(\d+)\.([\w-]+)$/.exec(value) : null;
  if (!m) return null;
  const step = Number(m[1]);
  return step < TOUR_STEPS.length ? { step, rfpId: m[2] } : null;
}

/** The page for a step, with the tour carried along. */
export function tourHref(step: number, rfpId: string): string {
  const [path, query] = TOUR_STEPS[step].path.replace("{rfp}", rfpId).split("?");
  const q = new URLSearchParams(query);
  q.set(TOUR_PARAM, `${step}.${rfpId}`);
  return `${path}?${q.toString()}`;
}
