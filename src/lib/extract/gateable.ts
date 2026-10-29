/**
 * D-209 and D-284: the kinds a person can make a gate. What TSI must answer or comply with, and boilerplate
 * such as a term or condition someone must review, which stays boilerplate. Headings and lead-ins never are.
 */
export const GATEABLE_KINDS: readonly string[] = ["question", "instruction", "boilerplate"];

/** Why a row of another kind can't be a gate. */
export const NOT_GATEABLE = "A heading or a lead-in cannot be a gate. Mark its kind first.";
