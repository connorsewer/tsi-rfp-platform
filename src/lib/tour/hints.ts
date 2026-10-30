import type { ChapterKey } from "./steps";

/**
 * D-131, D-206 (DESIGN.md rule 1). A place's landing page shows its guidance strip: one line on what
 * the place is for, with "Take the tour" to open that page's tour card. It stays until the person
 * presses Hide (which hides every page's strip) or for GUIDE_DAYS from the day the first strip showed
 * them, kept as one stamp per person. The words are short on purpose; the card has the rest.
 */
export interface PageHint {
  id: string;
  /** Matches the pathname; group 1, when there is one, is the RFP id. */
  match: RegExp;
  text: string;
  chapter: ChapterKey;
  step: number;
  /** D-272: the controls or tabs its words name, as they show, which `labels.test.ts` holds to the app. */
  names?: string[];
}

export const PAGE_HINTS: PageHint[] = [
  { id: "today", match: /^\/today$/, text: "Everything waiting on you, most urgent first.", chapter: "today", step: 0 },
  { id: "intake", match: /^\/intake$/, text: "Intake: new RFP emails and portal notices. A person decides what each becomes.", chapter: "intake", step: 0 },
  { id: "rfps", match: /^\/rfps$/, text: "Every bid, at one of six stages.", chapter: "flow", step: 0 },
  { id: "library", match: /^\/content$/, text: "The library: every approved answer, and where each one came from.", chapter: "library", step: 0 },
  { id: "library-review", match: /^\/content\/review$/, text: "Answers due a recheck. Keep, edit or retire each one. A row with no mark has not been reviewed yet.", chapter: "library", step: 2 },
  { id: "library-inbox", match: /^\/content\/inbox$/, text: "Answers approved on RFPs that the library does not have yet.", chapter: "library", step: 3 },
  { id: "library-search", match: /^\/content\/search$/, text: "Ask in the buyer's words. The closest entries come first, by meaning, and an answer written from them is one more click, with its cost shown first.", chapter: "library", step: 0 },
  { id: "library-facts", match: /^\/content\/facts$/, text: "The numbers TSI states. Every draft checks its numbers against them.", chapter: "library", step: 4 },
  { id: "people", match: /^\/people$/, text: "Experts and their backups. Away dates send questions to the backup.", chapter: "people", step: 0 },
  { id: "insights", match: /^\/insights$/, text: "Insights: how bids, the library and the team are doing. Nothing here changes anything.", chapter: "insights", step: 0 },
  { id: "settings-crm", match: /^\/settings\/crm$/, text: "The CRM connection: what comes in every five minutes and what the app writes back.", chapter: "crm", step: 0 },
  { id: "settings-people", match: /^\/settings\/people$/, text: "Subject areas and who answers them. Marking someone away sends their questions to the backup until they are back.", chapter: "people", step: 0 },
  { id: "settings", match: /^\/settings$/, text: "The team, roles and sign-in. Policy, CRM, Agents and System are the other tabs.", chapter: "admin", step: 0, names: ["Policy", "CRM", "Agents", "System"] },
];

/**
 * DESIGN.md rule 1 (D-198): pages inside an RFP show no hint. The RFP's More menu offers "How this
 * stage works" instead, which opens the same tour card a stage's hint used to point at.
 */
export interface StageGuide {
  id: string;
  /** Matches the pathname; group 1 is the RFP id. */
  match: RegExp;
  chapter: ChapterKey;
  step: number;
}

export const STAGE_GUIDES: StageGuide[] = [
  { id: "files", match: /^\/rfps\/([^/]+)\/package$/, chapter: "flow", step: 3 },
  { id: "requirements", match: /^\/rfps\/([^/]+)\/requirements$/, chapter: "flow", step: 4 },
  { id: "fields", match: /^\/rfps\/([^/]+)\/extraction$/, chapter: "flow", step: 5 },
  { id: "triage", match: /^\/rfps\/([^/]+)\/decision$/, chapter: "flow", step: 6 },
  { id: "plan", match: /^\/rfps\/([^/]+)\/plan$/, chapter: "flow", step: 7 },
  { id: "proposed-changes", match: /^\/rfps\/([^/]+)\/drafting\/changes$/, chapter: "flow", step: 8 },
  { id: "qa", match: /^\/rfps\/([^/]+)\/qa$/, chapter: "flow", step: 3 },
  { id: "draft", match: /^\/rfps\/([^/]+)\/drafting$/, chapter: "flow", step: 8 },
  { id: "review", match: /^\/rfps\/([^/]+)\/review\/approve$/, chapter: "flow", step: 9 },
  { id: "final-qa", match: /^\/rfps\/([^/]+)\/review\/final-qa$/, chapter: "flow", step: 10 },
  { id: "submit", match: /^\/rfps\/([^/]+)\/submission$/, chapter: "flow", step: 11 },
  { id: "debrief", match: /^\/rfps\/([^/]+)\/submission\/debrief$/, chapter: "flow", step: 12 },
];

/** The tour card that teaches the RFP view on this path, else its parent view's ("drafting/registry" is Draft's). */
export function stageGuideFor(pathname: string): StageGuide | null {
  const find = (path: string) => STAGE_GUIDES.find((g) => g.match.test(path)) ?? null;
  return find(pathname) ?? (/^\/rfps\/[^/]+\/[^/]+\/./.test(pathname) ? find(pathname.replace(/\/[^/]+$/, "")) : null);
}

/** The per-person stamp of the day guidance first showed, kept with the hints seen. */
export const GUIDE_SINCE = "guide-since:";
export const GUIDE_DAYS = 14;

/** When guidance first showed this person, or null before it has. */
export function guideSince(seen: string[]): Date | null {
  const mark = seen.find((h) => h.startsWith(GUIDE_SINCE));
  const at = mark ? new Date(mark.slice(GUIDE_SINCE.length)) : null;
  return at && !Number.isNaN(at.getTime()) ? at : null;
}

/** Guidance has run its GUIDE_DAYS for this person. */
export function guidanceOver(seen: string[], now: Date): boolean {
  const since = guideSince(seen);
  return !!since && now.getTime() - since.getTime() >= GUIDE_DAYS * 86_400_000;
}

/**
 * The strip for a page, with the RFP it's on, while the person's guidance runs and they haven't hidden it.
 * Today's waits until the welcome is answered: until then the welcome card says what Today is for.
 */
export function hintFor(pathname: string, seen: string[], { now = new Date(), welcomed = true }: { now?: Date; welcomed?: boolean } = {}): { hint: PageHint; rfpId: string | null } | null {
  if (guidanceOver(seen, now)) return null;
  for (const hint of PAGE_HINTS) {
    const m = hint.match.exec(pathname);
    if (m) return seen.includes(hint.id) || (hint.id === "today" && !welcomed) ? null : { hint, rfpId: m[1] ?? null };
  }
  return null;
}
