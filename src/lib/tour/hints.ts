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
  { id: "intake", match: /^\/intake$/, text: "Intake: new RFP emails and portal notices. A person decides what each becomes.", chapter: "intake", step: 0 },
  { id: "rfps", match: /^\/rfps$/, text: "Every bid, at one of six stages.", chapter: "flow", step: 0 },
  { id: "files", match: /^\/rfps\/([^/]+)\/package$/, text: "Triage starts here: check the files and the portal, then confirm the Triage checks.", chapter: "flow", step: 3 },
  { id: "requirements", match: /^\/rfps\/([^/]+)\/requirements$/, text: "Every line the AI pulled from the RFP. Only questions go to Draft.", chapter: "flow", step: 4 },
  { id: "fields", match: /^\/rfps\/([^/]+)\/extraction$/, text: "The facts the AI read. Confirm a value and it feeds the header, Today and the CRM.", chapter: "flow", step: 5 },
  { id: "triage", match: /^\/rfps\/([^/]+)\/decision$/, text: "Decision: the AI suggests pursue or pass and a tier. You make the call.", chapter: "flow", step: 6 },
  { id: "plan", match: /^\/rfps\/([^/]+)\/plan$/, text: "Plan & assign: confirm the tier and plan, and who's on it.", chapter: "flow", step: 7 },
  { id: "proposed-changes", match: /^\/rfps\/([^/]+)\/drafting\/changes$/, text: "Proposed changes: read each one, edit it if you like, then accept or reject it. Nothing changes until you accept.", chapter: "flow", step: 8 },
  { id: "qa", match: /^\/rfps\/([^/]+)\/qa$/, text: "Q&A: questions to the buyer and their answers. Nothing sends from here: send them the way the RFP asks, then mark them sent.", chapter: "flow", step: 3 },
  { id: "draft", match: /^\/rfps\/([^/]+)\/drafting$/, text: "Draft: every answer is written from the library and cites its sources.", chapter: "flow", step: 8 },
  { id: "review", match: /^\/rfps\/([^/]+)\/review\/approve$/, text: "Review: drafts waiting for sign-off, with checks on what their sources don't support.", chapter: "flow", step: 9 },
  { id: "final-qa", match: /^\/rfps\/([^/]+)\/review\/final-qa$/, text: "Final QA: the last read of the whole response before it's authorized.", chapter: "flow", step: 10 },
  { id: "submit", match: /^\/rfps\/([^/]+)\/submission$/, text: "Submit: the export, authorization and receipt in one checklist.", chapter: "flow", step: 11 },
  { id: "debrief", match: /^\/rfps\/([^/]+)\/submission\/debrief$/, text: "Debrief: record the outcome, and the library learns what won.", chapter: "flow", step: 12 },
  { id: "library", match: /^\/content$/, text: "The library: every approved answer, and where each one came from.", chapter: "library", step: 0 },
  { id: "library-review", match: /^\/content\/review$/, text: "Answers due a recheck. Keep, edit or retire each one.", chapter: "library", step: 2 },
  { id: "library-inbox", match: /^\/content\/inbox$/, text: "Answers approved on bids that the library doesn't have yet.", chapter: "library", step: 3 },
  { id: "library-search", match: /^\/content\/search$/, text: "Ask in the buyer's words. The closest entries come first, by meaning, and an answer written from them is one more click, with its cost shown first.", chapter: "library", step: 0 },
  { id: "library-facts", match: /^\/content\/facts$/, text: "The numbers TSI states. Every draft checks its numbers against them.", chapter: "library", step: 4 },
  { id: "people", match: /^\/people$/, text: "Experts and their backups. Away dates send questions to the backup.", chapter: "people", step: 0 },
  { id: "insights", match: /^\/insights$/, text: "Insights: how bids, the library and the team are doing. Nothing here changes anything.", chapter: "insights", step: 0 },
  { id: "settings-crm", match: /^\/settings\/crm$/, text: "The CRM connection: what comes in every five minutes and what the app writes back.", chapter: "crm", step: 0 },
  { id: "settings-people", match: /^\/settings\/people$/, text: "Subject areas and who answers them. Marking someone away sends their questions to the backup until they're back.", chapter: "people", step: 0 },
  { id: "settings", match: /^\/settings$/, text: "The team, roles and sign-in. Policy, CRM, Agents and System sit beside it.", chapter: "admin", step: 0 },
];

/** The hint for a page, with the RFP it's on, if the person hasn't retired it. */
export function hintFor(pathname: string, seen: string[]): { hint: PageHint; rfpId: string | null } | null {
  for (const hint of PAGE_HINTS) {
    const m = hint.match.exec(pathname);
    if (m) return seen.includes(hint.id) ? null : { hint, rfpId: m[1] ?? null };
  }
  return null;
}
