/**
 * WR Berkley, 8 Oct: a draft opened "The supplied records identify the dependencies below", a note
 * to the team, not words for the buyer. The drafter is told not to (AI-TASK-009); this catches the
 * ones that slip through, for the reviewer. Pure.
 */
const META = /\b(?:(?:the|these|those) (?:supplied|provided|retrieved|available|cited) (?:records?|sources?|materials?|documents?|content|excerpts?)|(?:the|these) (?:sources?|records|excerpts) (?:provided|supplied|identify|indicate|show|state|do not|don't|does not|doesn't)|(?:not|isn't|is not) (?:stated|specified|covered|addressed|described) in the (?:sources?|records|materials?|library)|(?:the|our) (?:content )?library)\b/gi;

/** The phrases where the answer talks about its own sources instead of to the buyer. */
export function metaTalkIn(text: string): string[] {
  return [...new Set([...text.matchAll(META)].map((m) => m[0]))];
}
