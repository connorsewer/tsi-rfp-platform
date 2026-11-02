import type { ChapterKey } from "./steps";

/**
 * The tour card that teaches each RFP view. The RFP's More menu offers it as "How this stage works".
 * No page shows a guidance strip (D-360); the tour stays in the person menu, ⌘K and Today.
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
