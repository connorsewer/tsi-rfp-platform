import type { ChapterKey } from "./steps";

/**
 * D-131. The first time someone opens one of these pages, one quiet line says what the page is
 * for, with "Show me" to open that page's tour card. Closing it or following it retires it for
 * that person. The words are short on purpose; the card has the rest.
 */
export interface PageHint {
  id: string;
  /** Matches the pathname; group 1, when there is one, is the RFP id. */
  match: RegExp;
  text: string;
  chapter: ChapterKey;
  step: number;
}

export const PAGE_HINTS: PageHint[] = [
  { id: "rfps", match: /^\/rfps$/, text: "Every bid, at one of six stages.", chapter: "flow", step: 1 },
  { id: "triage", match: /^\/rfps\/([^/]+)\/decision$/, text: "Triage: the AI suggests pursue or pass and a tier. You make the call.", chapter: "flow", step: 3 },
  { id: "plan", match: /^\/rfps\/([^/]+)\/plan$/, text: "Plan & assign: who owns the bid and who writes each answer.", chapter: "flow", step: 4 },
  { id: "draft", match: /^\/rfps\/([^/]+)\/drafting$/, text: "Draft: every answer is written from the library and cites its sources.", chapter: "flow", step: 5 },
  { id: "submit", match: /^\/rfps\/([^/]+)\/submission$/, text: "Submit: final checks, the export and sign-off in one checklist.", chapter: "flow", step: 7 },
  { id: "debrief", match: /^\/rfps\/([^/]+)\/submission\/debrief$/, text: "Debrief: record the outcome, and the library learns what won.", chapter: "flow", step: 8 },
  { id: "library", match: /^\/content$/, text: "The library: every approved answer, and where each one came from.", chapter: "library", step: 0 },
  { id: "library-review", match: /^\/content\/review$/, text: "Answers due a recheck. Keep, edit or retire each one.", chapter: "library", step: 1 },
  { id: "library-inbox", match: /^\/content\/inbox$/, text: "Answers approved on bids that the library doesn't have yet.", chapter: "library", step: 2 },
  { id: "people", match: /^\/people$/, text: "Experts and their backups. Away dates send questions to the backup.", chapter: "library", step: 4 },
];

/** The hint for a page, with the RFP it's on, if the person hasn't retired it. */
export function hintFor(pathname: string, seen: string[]): { hint: PageHint; rfpId: string | null } | null {
  for (const hint of PAGE_HINTS) {
    const m = hint.match.exec(pathname);
    if (m) return seen.includes(hint.id) ? null : { hint, rfpId: m[1] ?? null };
  }
  return null;
}
