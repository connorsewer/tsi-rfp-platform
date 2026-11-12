import { TOUR_START, type ChapterKey } from "./steps";

/**
 * D-173. "How the app works": one map of the work for anyone, on the RFP team or not. It lays the
 * ideal RFP process out stage by stage (who does it, where the work is done, what moves it on)
 * and then the places around it, each with the tour that shows it. It holds no state of its own;
 * the tours and the person's chapters done do. Client-safe: no db.
 */
export const GUIDE_PARAM = "guide";

export interface GuideStage {
  key: string;
  label: string;
  /** What happens here, for someone who has never answered an RFP. */
  what: string;
  who: string;
  /** The tabs or page where the work is done. */
  where: string[];
  /** The act that ends the stage, as its button names it. */
  next: string;
  show: { chapter: ChapterKey; step: number };
}

export const GUIDE_STAGES: GuideStage[] = [
  {
    key: "intake",
    label: "Intake",
    what: "An RFP arrives: an email to the RFP mailbox, a notice from a buyer portal TSI watches, or one recorded by hand. The AI reads it and suggests what it is.",
    who: "The RFP team",
    where: ["Intake"],
    next: "Create the RFP",
    show: { chapter: "intake", step: 2 },
  },
  {
    key: "triage",
    label: "Triage",
    what: "Read the RFP once, front to back: check the files are all there, the requirements the AI pulled, and the key dates. Then decide whether TSI should bid.",
    who: "The RFP lead",
    where: ["Files and checks", "Requirements", "Fields", "Decision"],
    next: "Record pursue",
    show: { chapter: "flow", step: 3 },
  },
  {
    key: "plan",
    label: "Plan & assign",
    what: "Decide how much support the bid gets, the plan and timeline, and who owns, leads and writes it. Gaps and required forms and exhibits are laid out here.",
    who: "The RFP lead and the opportunity owner",
    where: ["Plan"],
    next: "Confirm tier and plan",
    show: { chapter: "flow", step: 7 },
  },
  {
    key: "draft",
    label: "Draft",
    what: "Every question gets an answer drafted from TSI's approved library, citing its sources. Writers edit and approve; what the library cannot answer goes to an expert. Proposal puts the whole package in the brand's Word template as you go.",
    who: "Writers, with experts",
    where: ["Answers", "Library used", "Facts registry", "Proposal"],
    next: "Approve answer",
    show: { chapter: "flow", step: 8 },
  },
  {
    key: "review",
    label: "Review",
    what: "Drafts are signed off, experts confirm what is theirs, the buyer's Q&A and addenda are checked, and one last read covers the whole response.",
    who: "The RFP lead and experts",
    where: ["To approve", "Expert questions", "Reviewer packets", "Final QA"],
    next: "Sign off final QA",
    show: { chapter: "flow", step: 9 },
  },
  {
    key: "submit",
    label: "Submit",
    what: "Export the response in the buyer's own format. A person authorizes it, a person sends it, and the receipt is kept. The AI never submits.",
    who: "The RFP lead",
    where: ["Checklist", "Export"],
    next: "Authorize submission, then Record receipt",
    show: { chapter: "flow", step: 11 },
  },
  {
    key: "debrief",
    label: "Debrief",
    what: "Record whether TSI won, what worked and which answers to reuse. The library learns from it, and with CRM writing on, the outcome goes back to the CRM.",
    who: "The RFP lead",
    where: ["Debrief"],
    next: "Record outcome",
    show: { chapter: "flow", step: 12 },
  },
];

export interface GuidePlace {
  chapter: ChapterKey;
  label: string;
  why: string;
}

/** The places around the stages, in the order someone meets them. */
export const GUIDE_PLACES: GuidePlace[] = [
  { chapter: "today", label: "Today", why: "Where your day starts: every act waiting on you, across every RFP and the library, with its form right there." },
  { chapter: "library", label: "Library", why: "TSI's approved answers. Drafts come from here, and approved answers from bids flow back in." },
  { chapter: "people", label: "People", why: "Who owns each subject, and who covers while they are away. Expert questions follow this." },
  { chapter: "crm", label: "CRM", why: "Every RFP is linked to its CRM record. When the CRM says a bid your team works on went out or has a result, Today asks you to record it." },
  { chapter: "insights", label: "Insights", why: "Win rate, what is due, library health and where work waits, for leaders and the team." },
  { chapter: "admin", label: "Settings", why: "The team and roles, the rules the AI works to, the CRM connection, agents and the system." },
];

/** A tour step from anywhere: Today picks the RFP to walk when the chapter needs one. */
export function guideStepHref(chapter: ChapterKey, step = 0): string {
  return `${TOUR_START}&chapter=${chapter}${step ? `&step=${step}` : ""}`;
}

/** The current page with the guide open (or closed), keeping everything else in its query. */
export function withGuide(pathname: string, search: string, open: boolean): string {
  const q = new URLSearchParams(search);
  if (open) q.set(GUIDE_PARAM, "1");
  else q.delete(GUIDE_PARAM);
  return `${pathname}${q.size ? `?${q}` : ""}`;
}
