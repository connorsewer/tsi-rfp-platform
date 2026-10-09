/** G-11a. What the purge reports, in words, without loading the purge itself (Today reads this). */

export const CATEGORIES = ["sessions", "review_links", "jobs", "ai_output", "export_files", "closed_rfp_text", "intake_files"] as const;
export type Category = (typeof CATEGORIES)[number];

export const CATEGORY_WORDS: Record<Category, string> = {
  sessions: "ended sessions",
  review_links: "unanswered review links",
  jobs: "finished background runs",
  ai_output: "AI output texts",
  export_files: "export files",
  closed_rfp_text: "closed RFPs' file text",
  intake_files: "closed Intake notices' file folders",
};

export interface PurgeReport {
  at: string;
  /** What went, by category: only approved categories. */
  removed: Partial<Record<Category, number>>;
  /** What would go once approved. */
  waiting: Partial<Record<Category, number>>;
  ask: { turns: number; conversations: number; calls: number };
}

/** In words: "Removed 12 ended sessions and 3 export files. 40 AI output texts wait for approval." */
export function summary(r: PurgeReport): string {
  const list = (m: Partial<Record<Category, number>>) =>
    CATEGORIES.filter((c) => m[c]).map((c) => `${m[c]!.toLocaleString("en-US")} ${CATEGORY_WORDS[c]}`);
  const gone = list(r.removed);
  const ask = r.ask.turns + r.ask.conversations;
  if (ask) gone.push(`${ask.toLocaleString("en-US")} old Ask turns and conversations`);
  const wait = list(r.waiting);
  const and_ = (xs: string[]) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`);
  const parts = [gone.length ? `Removed ${and_(gone)}.` : "Nothing was removed."];
  if (wait.length) parts.push(`${and_(wait)} would go once Retention on Policy is approved.`);
  return parts.join(" ");
}
