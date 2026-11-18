/**
 * Deepened in D-131. The tour is a few short chapters, one card per
 * page. The param `tour=<chapter>.<step>[.<rfpId>]` carries it from page to page; chapters that
 * walk an RFP carry its id. `/today?tour=start` picks where the person left off, or the first
 * chapter they haven't finished.
 */
import type { Role } from "@/lib/auth/accounts";
import type { PracticeTask } from "./practice";
import { DUE_WINDOW_DAYS } from "@/lib/insights/filter-words";

export interface TourStep {
  /** Path with `{rfp}` for the RFP the chapter walks; may carry its own query. */
  path: string;
  title: string;
  body: string;
  /** What the step is about on that page; the card rings the first match and sits beside it. */
  anchor: string;
  /** D-173: the act that moves the work on from here, named as the button names it. */
  next?: string;
  /** D-272: the controls its words name, as they show, which `labels.test.ts` holds to the app. */
  names?: string[];
  /** Practice only (D-132): the act the card asks for, ticked once it's done on the practice RFP. */
  task?: { key: PracticeTask; label: string };
}

export type ChapterKey = "basics" | "flow" | "practice" | "today" | "intake" | "library" | "people" | "insights" | "crm" | "admin";

export interface TourChapter {
  key: ChapterKey;
  title: string;
  /** One line on the chapter's first card, in the guide and in ⌘K. */
  blurb: string;
  minutes: number;
  /** Who the chapter is offered to. Anyone can still open it from ⌘K or the guide. */
  roles: Role[];
  /** The chapter walks one RFP, so its steps carry the RFP's id. */
  rfp: boolean;
  steps: TourStep[];
}

const EVERYONE: Role[] = ["super_admin", "writer", "viewer"];

/** D-173. The whole app in one pass, for anyone, on the RFP team or not. */
const BASICS: TourStep[] = [
  {
    path: "/today",
    title: "Today",
    body: "Your own list of what needs you, across every RFP and the library, soonest due first. Open one, act on it right here, and the next one comes up. Most days start and end here.",
    anchor: "[data-queue]",
  },
  {
    path: "/intake",
    title: "Intake",
    body: "Where new work arrives: emails to the RFP mailbox and notices from the buyer portals TSI watches. The AI reads each one. A person decides whether it becomes an RFP.",
    anchor: "main h1",
  },
  {
    path: "/rfps",
    title: "RFPs",
    body: "Every bid in one list. Each sits at one of six stages: Triage, Plan & assign, Draft, Review, Submit and Debrief. Open one to work on it.",
    anchor: "main table, main [role='table']",
  },
  {
    path: "/rfps/{rfp}/decision",
    title: "Inside an RFP",
    body: "The six stages run across the top. A tick means done and the dot marks where the RFP is. Each stage's work sits in the tabs under it, and the RFP moves on when a person records the act that ends a stage.",
    anchor: "nav[aria-label='Stages']",
  },
  {
    path: "/content",
    title: "Library",
    body: "Every approved answer TSI has given, with where it came from and where it has been used. Drafts are written from it and cite it, so keeping it right keeps every bid right.",
    anchor: "nav[aria-label='Library views']",
  },
  {
    path: "/people",
    title: "People",
    body: "The experts behind each subject, with a backup for each. What the library cannot answer goes to them as a question.",
    anchor: "main h1",
  },
  {
    path: "/insights",
    title: "Insights",
    body: "How bids are going, how healthy the library is and where the team's work waits. Nothing on it can be changed, so look around freely.",
    anchor: "nav[aria-label='Insights views']",
  },
  {
    path: "/settings",
    title: "Settings",
    body: "The team and their roles, the rules the AI works to, the CRM connection, agents and the system. A super admin sets most of it once.",
    anchor: "nav[aria-label='Settings views']",
  },
  {
    path: "/today",
    title: "Search and help",
    body: "Press ⌘K on any page to find an RFP or an answer, jump anywhere, or ask how to do something. Your name at the bottom of the rail opens every tour and How the app works.",
    anchor: "[data-tour='search']",
    names: ["⌘K", "How the app works"],
  },
];

const FLOW: TourStep[] = [
  {
    path: "/rfps/{rfp}/decision",
    title: "Six stages",
    body: "An RFP moves left to right. Each stage ends with one act a person records, and then the RFP moves on by itself. Opening an RFP always lands on the stage it is in.",
    anchor: "nav[aria-label='Stages']",
  },
  {
    path: "/rfps/{rfp}/decision",
    title: "Who works on it",
    body: "The header shows when it is due in TSI's time, who owns it and what was decided. More for this RFP, in the header, changes the opportunity owner, the RFP lead and the writer.",
    anchor: "[data-tour='rfp-header']",
    names: ["More for this RFP"],
  },
  {
    path: "/rfps/{rfp}/decision",
    title: "The RFP",
    body: "A quick look at what the AI read: key facts, requirements, the buyer's Q&A, the files, and what the CRM holds on this bid. Anything waiting on you sits at the top.",
    anchor: "[data-tour='rfp']",
  },
  {
    path: "/rfps/{rfp}/package",
    title: "Triage: files and checks",
    body: "The AI reads every file when the package arrives. Check the portal and the files against the list, and mark anything that looks missing.",
    anchor: "#complete-h",
    next: "Confirm Triage checks",
    names: ["Confirm Triage checks"],
  },
  {
    path: "/rfps/{rfp}/requirements",
    title: "Requirements",
    body: "Every line the AI pulled from the RFP: a question, an instruction, boilerplate or a heading at one of four levels. Only questions go to Draft, under their headings. Edit, Add below or Join a split question, or select rows and use Mark as.",
    anchor: "main table, main [role='table']",
    names: ["Edit", "Add below", "Join", "Mark as"],
  },
  {
    path: "/rfps/{rfp}/extraction",
    title: "Fields",
    body: "The facts the AI read, like the due dates and how to submit. Open a row to see where it came from and confirm the value. Confirmed dates feed the header, Today and the CRM.",
    anchor: "[aria-label='Extracted fields']",
  },
  {
    path: "/rfps/{rfp}/decision",
    title: "Decision",
    body: "The decision package weighs fit, risk, effort and the gates that can make TSI not eligible, and suggests whether to pursue and at what tier. A person makes the call and says why.",
    anchor: "[data-stage='triage']",
    next: "Record pursue decision moves it to Plan & assign",
    names: ["Record pursue decision"],
  },
  {
    path: "/rfps/{rfp}/plan",
    title: "Plan & assign",
    body: "Confirm the tier and the plan, and see who works on it, the kick-off questions, the gaps to fill, the forms and exhibits, and the timeline.",
    anchor: "[data-stage='plan']",
    next: "Confirm tier and plan moves it to Draft",
    names: ["Confirm tier and plan"],
  },
  {
    path: "/rfps/{rfp}/drafting",
    title: "Draft",
    body: "Each answer is drafted from the library and cites its sources. Edit answer opens a formatting editor, Revise has the AI redraft from your note, and More holds Ask an expert.",
    anchor: "[data-stage='draft']",
    next: "Approve answer, or approve every clean answer at once",
    names: ["Edit answer", "Revise", "Ask an expert", "Approve answer"],
  },
  {
    path: "/rfps/{rfp}/review/approve",
    title: "Review",
    body: "To approve holds drafts waiting for sign-off. Expert questions and reviewer packets track what experts owe. What TSI asked the buyer, and the addenda, stay on Buyer Q&A under Plan & assign.",
    anchor: "[data-stage='review']",
  },
  {
    path: "/rfps/{rfp}/review/final-qa",
    title: "Final QA",
    body: "The last read of the whole response, once every question is done and the Q&A, addenda and portal are checked.",
    anchor: "#s-final-qa",
    next: "Start final QA, then Sign off final QA",
    names: ["Start final QA", "Sign off final QA"],
  },
  {
    path: "/rfps/{rfp}/submission",
    title: "Submit",
    body: "Readiness lists what is left. A person authorizes the submission and a person sends it; the AI never does. Export has the buyer's own format and a Word copy to edit.",
    anchor: "[data-stage='submit']",
    next: "Authorize submission, then Record receipt",
    names: ["Authorize submission", "Record receipt"],
  },
  {
    path: "/rfps/{rfp}/submission/debrief",
    title: "Debrief",
    body: "Record the outcome, what worked and which answers to reuse. The library learns from it, and with CRM writing on, the outcome goes back to the CRM.",
    anchor: "[data-stage='debrief']",
    next: "Record outcome closes the RFP",
    names: ["Record outcome"],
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
    body: "Someone leads every bid. Use Assign a deal owner and lead in Who works on it and make yourself the RFP lead.",
    anchor: "[data-tour='who']",
    names: ["Assign a deal owner and lead", "Who works on it"],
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
    body: "The licence question has no answer in the library. Open it and choose Ask an expert. Nothing is emailed from practice; the question just waits for a reply.",
    anchor: "[data-stage='draft']",
    names: ["Ask an expert"],
    task: { key: "ask", label: "Ask an expert about the licence" },
  },
  {
    path: "/rfps/{rfp}/submission",
    title: "That is the loop",
    body: "Submit gathers the export, authorization and receipt. You have done what a real bid asks of you. Start the practice over from ⌘K whenever you like.",
    anchor: "[data-stage='submit']",
    names: ["Start the practice over"],
  },
];

const TODAY: TourStep[] = [
  {
    path: "/today",
    title: "Your queue",
    body: "Every act waiting on you, grouped Late, Due today, This week, Later and Anytime. Answers to approve, gates, intake, library reviews: each shows here once it is yours.",
    anchor: "[data-queue]",
  },
  {
    path: "/today",
    title: "Needs me, Waiting, Done",
    body: "Needs me lists work for you to do. Waiting is what other people owe on your bids. Done today keeps what you recorded, with who and why.",
    anchor: "nav[aria-label='Show']",
    names: ["Needs me", "Waiting", "Done today"],
  },
  {
    path: "/today",
    title: "One RFP at a time",
    body: "Choose an RFP to see only its acts, Mine for your own, or Library for the library's upkeep.",
    anchor: "nav[aria-label^='Filter']",
  },
  {
    path: "/today",
    title: "Act right here",
    body: "The open act has its form beside the list, with what you need to decide. Record it and the next one comes up. Press O to open it in its stage instead.",
    anchor: "section[aria-label='Acts'] + section",
  },
  {
    path: "/today",
    title: "Undo and keys",
    body: "Each record waits a few seconds with Undo, or ⌘Z. J and K move through the list, ⌘↵ records, and ? shows every key on any page.",
    anchor: "[data-queue]",
    names: ["Undo", "⌘Z"],
  },
];

const INTAKE: TourStep[] = [
  {
    path: "/intake",
    title: "What arrives",
    body: "Emails to the RFP mailbox, notices from the buyer portals TSI watches, and anything recorded by hand. Nothing becomes an RFP until a person says so.",
    anchor: "main h1",
  },
  {
    path: "/intake",
    title: "The system's read",
    body: "The AI reads each item and suggests what it is and what to do, with a fit line from past bids. A blue dot means it waits on a person.",
    anchor: "table[aria-label='Intake queue'], ul[aria-label='Intake queue']",
  },
  {
    path: "/intake",
    title: "Choose an outcome",
    body: "Open an item and pick its Outcome: Convert to an RFP, Add to an existing RFP, Route to an owner or Keep for later. The AI's pick is marked suggested; a person decides.",
    anchor: "table[aria-label='Intake queue'], ul[aria-label='Intake queue']",
    next: "Create the RFP, Add to the RFP or Record outcome",
    names: ["Convert to an RFP", "Add to an existing RFP", "Route to an owner", "Keep for later", "Create the RFP", "Add to the RFP", "Record outcome"],
  },
  {
    path: "/intake",
    title: "Portal notices",
    body: "A notice from the portal watch says why it came in: the buyer, the dates, past bids like it and what to check first, so the call takes a minute.",
    anchor: "table[aria-label='Intake queue'], ul[aria-label='Intake queue']",
  },
  {
    path: "/intake",
    title: "Add one by hand",
    body: "Got an RFP some other way? New intake, or N, records it and it gets the same read. Intake items also show on Today when they are yours.",
    anchor: "#new-intake",
    names: ["New intake"],
  },
];

const LIBRARY: TourStep[] = [
  {
    path: "/content",
    title: "The library",
    body: "Every approved answer TSI has given, with where it came from and where it has been used. Drafts are written from here, so what is in it decides what goes out.",
    anchor: "nav[aria-label='Library views']",
  },
  {
    path: "/content",
    title: "Find and edit",
    body: "Search or filter, then open an entry. Edit, or E, opens the editor with formatting. Saving an approved entry sends it for review or approves it, so every change is on record.",
    anchor: "[aria-label='Search the library']",
    names: ["Edit"],
  },
  {
    path: "/content/review",
    title: "To review",
    body: "Answers due a recheck, or flagged by a check, wait here. Keep, edit or retire each one. When an answer has an owner, they are asked first.",
    anchor: "nav[aria-label='Library views'] a[href='/content/review']",
  },
  {
    path: "/content/inbox",
    title: "From RFPs",
    body: "Answers approved on a bid that the library does not have yet, and edits people keep making. Approve the good ones, so the next RFP starts from them.",
    anchor: "nav[aria-label='Library views'] a[href='/content/inbox']",
  },
  {
    path: "/content/facts",
    title: "Facts",
    body: "The numbers and claims TSI states, each with its source. Every draft checks its numbers against these and flags any it cannot find.",
    anchor: "nav[aria-label='Library views'] a[href='/content/facts']",
  },
  {
    path: "/content/owners",
    title: "Owners",
    body: "Suggested owners for entries, matched to experts by topic and line. An owner is asked first when their entries come up for review.",
    anchor: "nav[aria-label='Library views'] a[href='/content/owners']",
  },
];

const PEOPLE: TourStep[] = [
  {
    path: "/people",
    title: "Subject areas",
    body: "Each subject area has an owner and a backup. Expert questions go to the owner, or to the backup while the owner is away.",
    anchor: "#areas-h",
  },
  {
    path: "/people",
    title: "Everyone",
    body: "Add a person, then name what they own or back up. Getting started shows how far each person who signs in has got with learning the app.",
    anchor: "#people-h",
  },
  {
    path: "/people",
    title: "Away",
    body: "Mark someone away until a date and their questions go to their backup until then. Back now ends it early.",
    anchor: "#people-h",
    names: ["Back now"],
  },
];

const INSIGHTS: TourStep[] = [
  {
    path: "/insights",
    title: "Leadership",
    body: `Live RFPs, what is due in the next ${DUE_WINDOW_DAYS} days, the win rate and how long bids take. Win rate counts only final outcomes, where the app and the CRM agree.`,
    anchor: "nav[aria-label='Insights views']",
  },
  {
    path: "/insights?view=library",
    title: "Library",
    body: "How much of the library is approved, what is due a review, the most used answers and the questions it could not answer.",
    anchor: "nav[aria-label='Insights views'] a[href='/insights?view=library']",
  },
  {
    path: "/insights?view=team",
    title: "Team",
    body: "Bids by analyst, open work by function, and how long experts take to reply. Use it to spot where work is waiting.",
    anchor: "nav[aria-label='Insights views'] a[href='/insights?view=team']",
  },
];

const CRM: TourStep[] = [
  {
    path: "/settings/crm",
    title: "Kept the same as the CRM",
    body: "The app reads the CRM every five minutes. New CRM records arrive as RFPs at their stage, and work done in the app is never overwritten.",
    anchor: "#sync, main h1",
  },
  {
    path: "/rfps/{rfp}/decision",
    title: "On every RFP",
    body: "The RFP shows what the CRM holds on the bid: its record, buyer contact, pricing model, deal and owner, and links to the HR, Info Sec, Legal and Finance reviews.",
    anchor: "[data-tour='rfp']",
  },
  {
    path: "/today",
    title: "Same RFP?",
    body: "When a CRM record looks like an RFP already here, Today asks whether they are the same, so nothing is tracked twice.",
    anchor: "[data-queue]",
    next: "Same RFP or Different RFPs",
    names: ["Same RFP", "Different RFPs"],
  },
  {
    path: "/settings/crm",
    title: "What goes back",
    body: "The app writes back only what it owns: the stage, the outcome a person recorded, the submission date and the bid's dates. A field someone changed in the CRM is held, not overwritten.",
    anchor: "#write, #sync, main h1",
  },
  {
    path: "/insights",
    title: "Win rate",
    body: "An outcome counts toward the win rate once the app and the CRM agree on it. A mismatch waits for a person to decide it.",
    anchor: "main h1",
  },
];

const ADMIN: TourStep[] = [
  {
    path: "/settings",
    title: "Workspace",
    body: "Sign-in, roles and time zone. A super admin invites people here and sets each role: a writer works on bids and the library, a viewer only reads.",
    anchor: "main h1",
  },
  {
    path: "/policy",
    title: "Policy",
    body: "Every rule the AI works to, like how long an answer stays fresh, waits for a super admin's approval here. Nothing changes until someone approves it.",
    anchor: "main h1",
  },
  {
    path: "/settings/crm",
    title: "CRM",
    body: "The CRM connection: the five-minute sync, a preview of what the app writes back, and the switch that turns writing off.",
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
    body: "The models each kind of work uses, spend against the weekly limit, how the checks are doing, the portal watch, email and backups.",
    anchor: "main h1",
  },
];

export const TOUR_CHAPTERS: TourChapter[] = [
  { key: "basics", title: "The app in two minutes", blurb: "Every place in the app and what it is for", minutes: 2, roles: EVERYONE, rfp: true, steps: BASICS },
  { key: "flow", title: "One RFP, start to finish", blurb: "Each stage, where its work is done and what moves it on", minutes: 3, roles: EVERYONE, rfp: true, steps: FLOW },
  { key: "practice", title: "Practice on a sample RFP", blurb: "Do each act yourself on a bid only you can see", minutes: 5, roles: ["super_admin", "writer"], rfp: true, steps: PRACTICE },
  { key: "today", title: "Your Today page", blurb: "Work your queue, filter it and undo", minutes: 1, roles: EVERYONE, rfp: false, steps: TODAY },
  { key: "intake", title: "Intake", blurb: "What arrives and how it becomes an RFP", minutes: 1, roles: EVERYONE, rfp: false, steps: INTAKE },
  { key: "library", title: "The library", blurb: "Where answers come from and how they stay right", minutes: 2, roles: EVERYONE, rfp: false, steps: LIBRARY },
  { key: "people", title: "People and experts", blurb: "Owners, backups and away dates", minutes: 1, roles: EVERYONE, rfp: false, steps: PEOPLE },
  { key: "insights", title: "Insights", blurb: "How bids, the library and the team are doing", minutes: 1, roles: EVERYONE, rfp: false, steps: INSIGHTS },
  { key: "crm", title: "How the CRM connects", blurb: "What comes in, what goes back, and Same RFP?", minutes: 1, roles: EVERYONE, rfp: true, steps: CRM },
  { key: "admin", title: "Settings", blurb: "Workspace, policy, CRM, agents and the system", minutes: 1, roles: EVERYONE, rfp: false, steps: ADMIN },
];

/** The stage-by-stage chapter, for its callers. */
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

/** One step of a chapter, for the guide's and the help's "Show me". */
export function stepStart(key: ChapterKey, step: number, rfpId: string | null): string | null {
  const c = chapter(key);
  if (!c || step < 0 || step >= c.steps.length || (c.rfp && !rfpId)) return null;
  return tourHref({ chapter: key, step, rfpId: c.rfp ? rfpId : null });
}

/** Practice walks the person's own practice RFP, which they start on purpose; every other chapter can be walked straight away. */
export const walksSample = (c: TourChapter) => c.key !== "practice";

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
