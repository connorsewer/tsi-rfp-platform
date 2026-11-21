import type { OpenLine } from "./open-work-lines";

/**
 * D-481 step 3 (Design, 18 Nov, MUST 4): the portal-check cards (Final QA, Checklist) and Checklist's Readiness rows say
 * open work's own sentence first, so every page reads the same words from one place. The page's own specifics follow it.
 */

/** Open work's sentence for one check: its lines' words, in order (a check a person holds has a line per person); null while nothing is open. */
export function lineSentence(lines: readonly OpenLine[], check: string): string | null {
  const words = lines.filter((l) => l.check === check).map((l) => l.words);
  return words.length ? words.join(" ") : null;
}

/** How many things are still open, in the one word every page uses for the count: "things", as Today says it. */
export function stillOpen(n: number): string {
  return `${n === 1 ? "1 thing is" : `${n} things are`} still open`;
}

/** Each check open work names, with its sentence: what Readiness reads by row key. */
export function lineSentences(lines: readonly OpenLine[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const check of new Set(lines.map((l) => l.check))) out[check] = lineSentence(lines, check)!;
  return out;
}

/** The open-work checks a stage's portal-check card confirms. */
const CARD_CHECKS: Record<"draft" | "review" | "submit", readonly string[]> = {
  draft: ["draft_checks"],
  review: ["review_checks", "addenda_read"],
  submit: ["submit_checks"],
};

/** A portal-check card with open work's sentence before its own note; unchanged while open work names none of its checks. */
export function withLineNote<T extends { stage: "draft" | "review" | "submit"; note: string }>(card: T, lines: readonly OpenLine[]): T {
  const said = CARD_CHECKS[card.stage].map((c) => lineSentence(lines, c)).filter((s): s is string => !!s);
  return said.length ? { ...card, note: `${said.join(" ")} ${card.note}` } : card;
}

/** Final QA's row says its own state (not started, in QA, signed off and by whom), which says more than its line. */
const OWN_WORDS = new Set(["final_qa"]);

/**
 * An open Readiness row's detail: open work's sentence first, then the row's specifics. A bare state of three words or
 * fewer ("Not read yet.") only repeats the sentence, so the sentence stands alone; a detail that already opens with it stays.
 */
export function readinessDetail(key: string, detail: string, said: string | undefined): string {
  if (!said || OWN_WORDS.has(key) || detail.startsWith(said)) return detail;
  return detail.trim().split(/\s+/).length <= 3 ? said : `${said} ${detail}`;
}
