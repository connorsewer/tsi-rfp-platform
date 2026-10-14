/**
 * D-205: the kinds of row that take an owner. A question's owner writes it; an instruction's owner
 * confirms TSI can comply with it. Headings and boilerplate ask nothing of anyone.
 */
export const OWNABLE_KINDS: readonly string[] = ["question", "instruction"];
