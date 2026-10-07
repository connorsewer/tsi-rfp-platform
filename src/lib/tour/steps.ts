/**
 * Flow review Phase 3 (FX-05), deepened in D-131. The tour is a few short chapters, one card per
 * page. The param `tour=<chapter>.<step>[.<rfpId>]` carries it from page to page; chapters that
 * walk an RFP carry its id. `/today?tour=start` picks where the person left off, or the first
 * chapter they haven't finished.
 */
import type { Role } from "@/lib/auth/accounts";
import type { PracticeTask } from "./practice";

export interface TourStep {
  /** Path with `{rfp}` for the RFP the chapter walks; may carry its own query. */
  path: string;
  title: string;
  body: string;
  /** What the step is about on that page; the card rings the first match and sits beside it. */
  anchor: string;
  /** Practice only (D-132): the act the card asks for, ticked once it's done on the practice RFP. */
  task?: { key: PracticeTask; label: string };
}

export type ChapterKey = "flow" | "practice" | "library" | "admin";

export interface TourChapter {
  key: ChapterKey;
  title: string;
  /** One line on the chapter's first card and in ⌘K. */
  blurb: string;
  minutes: number;
  /** Who the chapter is offered to. Anyone can still open it from ⌘K. */
  roles: Role[];
  /** The chapter walks one RFP, so its steps carry the RFP's id. */
  rfp: boolean;
  steps: TourStep[];
}

const FLOW: TourStep[] = [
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
    body: "The AI weighs fit, risk and effort, then suggests whether to pursue and at what tier. Gates are requirements that could rule TSI out. A pursue waits on the Triage checks of the portal and its files. A person makes every call.",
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
    body: "Each answer is drafted from the approved library and cites its sources. Draft one at a time or all at once. What the library can't answer goes to an expert. Final QA waits on the Draft checks of the portal's sections.",
    anchor: "[data-stage='draft']",
  },
  {
    path: "/rfps/{rfp}/drafting?filter=review",
    title: "Review",
    body: "Drafts wait here for approval. Checks flag any claim its sources don't support. Expert questions and their replies sit next door. The sign-off waits on the Review checks: Q&A, addenda, and what the portal shows that the files don't.",
    anchor: "[data-stage='review']",
  },
  {
    path: "/rfps/{rfp}/submission",
    title: "Submit",
    body: "Final checks, the export in the buyer's own format, sign-off and the receipt, in one checklist. The Submit checks, the buyer's instructions and a complete package, come before authorizing.",
    anchor: "[data-stage='submit']",
  },
  {
    path: "/rfps/{rfp}/submission/debrief",
    title: "Debrief",
    body: "Record the outcome and mark the answers worth reusing. The library learns from it, so the next similar RFP starts from what won.",
    anchor: "[data-stage='debrief']",
  },
];

const PRACTICE: TourStep[] = [
  {
    path: "/rfps/{rfp}/decision",
    title: "Make the call",
    body: "This practice RFP is yours alone and touches no real work. Read the AI's suggestion and the gates, then record whether to pursue.",
    anchor: "[data-stage='triage']",
    task: { key: "decide", label: "Record the pursue decision" },
  },
  {
    path: "/rfps/{rfp}/plan",
    title: "Take the lead",
    body: "Someone leads every bid. Use Assign at the top of the RFP and make yourself the lead.",
    anchor: "[data-stage='plan']",
    task: { key: "lead", label: "Make yourself the lead" },
  },
  {
    path: "/rfps/{rfp}/drafting",
    title: "Approve an answer",
    body: "Two answers are already drafted from the library. Open one, check the sources it cites, and approve it.",
    anchor: "[data-stage='draft']",
    task: { key: "approve", label: "Approve one answer" },
  },
  {
    path: "/rfps/{rfp}/drafting",
    title: "Ask an expert",
    body: "The licence question has no answer in the library. Open it and ask an expert. Nothing is emailed from practice; the question just waits for a reply.",
    anchor: "[data-stage='draft']",
    task: { key: "ask", label: "Ask an expert about the licence" },
  },
  {
    path: "/rfps/{rfp}/submission",
    title: "That's the loop",
    body: "Submit gathers the final checks, the export and sign-off. You've done what a real bid asks of you. Start the practice over from ⌘K whenever you like.",
    anchor: "[data-stage='submit']",
  },
];

const LIBRARY: TourStep[] = [
  {
    path: "/content",
    title: "The library",
    body: "Every approved answer TSI has given, with where it came from and where it's been used. Drafts are written from here, so what's in it decides what goes out.",
    anchor: "nav[aria-label='Library views']",
  },
  {
    path: "/content/review",
    title: "To review",
    body: "Answers due a recheck, or flagged by a check, wait here. Keep, edit or retire each one. When an answer has an owner, they're asked first.",
    anchor: "nav[aria-label='Library views'] a[href='/content/review']",
  },
  {
    path: "/content/inbox",
    title: "From RFPs",
    body: "Answers approved on a bid that the library doesn't have yet. Add the good ones, so the next RFP starts from them.",
    anchor: "nav[aria-label='Library views'] a[href='/content/inbox']",
  },
  {
    path: "/content",
    title: "Search anything",
    body: "⌘K finds any RFP, answer or act by its name or its words, and jumps to any page. Ask it how to do something, too.",
    anchor: "[data-tour='search']",
  },
  {
    path: "/people",
    title: "People",
    body: "The experts behind each subject, and their backups. Set someone away and their questions go to the backup until they're back.",
    anchor: "main h1",
  },
];

const ADMIN: TourStep[] = [
  {
    path: "/settings",
    title: "The team",
    body: "Whether each person signs in as themselves, and what each role can change. With sign-in on, you invite people right here and set their roles; People shows how far each has got with getting started.",
    anchor: "main h1",
  },
  {
    path: "/policy",
    title: "Policy",
    body: "Every rule the AI works to, like how long an answer stays fresh, waits for a super admin's approval here. Nothing is settled until someone approves it.",
    anchor: "main h1",
  },
  {
    path: "/settings/agents",
    title: "Agents",
    body: "Agents can do the same acts people do, with their own keys and daily caps. Whatever they propose waits for a person.",
    anchor: "main h1",
  },
  {
    path: "/settings/system",
    title: "System",
    body: "The models each kind of work uses, what's been spent, and how the checks are doing.",
    anchor: "main h1",
  },
];

export const TOUR_CHAPTERS: TourChapter[] = [
  { key: "flow", title: "One RFP, start to finish", blurb: "The six stages on a real bid", minutes: 2, roles: ["super_admin", "writer", "viewer"], rfp: true, steps: FLOW },
  { key: "practice", title: "Practice on a sample RFP", blurb: "Do each act yourself on a bid only you can see", minutes: 5, roles: ["super_admin", "writer"], rfp: true, steps: PRACTICE },
  { key: "library", title: "The library and search", blurb: "Where answers come from and how they stay fresh", minutes: 1, roles: ["super_admin", "writer"], rfp: false, steps: LIBRARY },
  { key: "admin", title: "Running the workspace", blurb: "Team, policy, agents and models", minutes: 1, roles: ["super_admin"], rfp: false, steps: ADMIN },
];

/** Kept for the first chapter's callers. */
export const TOUR_STEPS = FLOW;

export const TOUR_PARAM = "tour";
export const TOUR_START = "/today?tour=start";

export function chapter(key: string): TourChapter | undefined {
  return TOUR_CHAPTERS.find((c) => c.key === key);
}

export interface TourAt {
  chapter: ChapterKey;
  step: number;
  rfpId: string | null;
}

/** `flow.3.<rfp>`, `library.1`, or the first chapter's older `3.<rfp>`. */
export function parseTour(value: string | null): TourAt | null {
  const m = value ? /^(?:([a-z]+)\.)?(\d+)(?:\.([\w-]+))?$/.exec(value) : null;
  if (!m) return null;
  const c = chapter(m[1] ?? "flow");
  const step = Number(m[2]);
  if (!c || step >= c.steps.length) return null;
  const rfpId = m[3] ?? null;
  if (c.rfp !== !!rfpId) return null;
  return { chapter: c.key, step, rfpId };
}

export function tourValue(at: TourAt): string {
  return [at.chapter, at.step, at.rfpId].filter((x) => x !== null).join(".");
}

/** The page for a step, with the tour carried along. */
export function tourHref(at: TourAt): string {
  const c = chapter(at.chapter)!;
  const [path, query] = c.steps[at.step].path.replace("{rfp}", at.rfpId ?? "").split("?");
  const q = new URLSearchParams(query);
  q.set(TOUR_PARAM, tourValue(at));
  return `${path}?${q.toString()}`;
}

/** A chapter's first step; one that walks an RFP needs one to walk. */
export function chapterStart(key: ChapterKey, rfpId: string | null): string | null {
  const c = chapter(key);
  if (!c || (c.rfp && !rfpId)) return null;
  return tourHref({ chapter: key, step: 0, rfpId: c.rfp ? rfpId : null });
}

/** Practice walks the person's own practice RFP, which they start on purpose; every other chapter can be walked straight away. */
export const walksSample = (c: TourChapter) => c.key !== "practice";

/** The chapters offered to a role, in order. */
export function chaptersFor(role: Role): TourChapter[] {
  return TOUR_CHAPTERS.filter((c) => c.roles.includes(role));
}

/**
 * Where "Take the tour" goes: the step the person left, else the first chapter for their role
 * they haven't finished, else the first chapter again.
 */
export function tourResume(input: { role: Role; tourAt: string | null; done: string[]; sampleRfp: string | null }): string | null {
  const at = parseTour(input.tourAt);
  if (at) return tourHref(at);
  const offered = chaptersFor(input.role).filter(walksSample);
  const next = offered.find((c) => !input.done.includes(c.key) && (!c.rfp || input.sampleRfp)) ?? offered[0];
  return next ? chapterStart(next.key, input.sampleRfp) : null;
}
