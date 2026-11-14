import type { DraftingSpeed } from "@/lib/domain/enums";

/** D-515. The drafting speeds' words, pure so a page and a client component can share them (`speed.ts`). */

export const SPEED_WORDS: Record<DraftingSpeed, string> = { standard: "Standard", full: "Full" };

/** What each speed means, in the words the page and Ask use. */
export const SPEED_MEANS: Record<DraftingSpeed, string> = {
  standard: "Short, direct answers.",
  full: "Every part answered in depth: how, who, how often and the proof.",
};

/**
 * The revision note that brings one answer to a speed: "Write it fuller" on a Standard RFP,
 * "Write it shorter" on a Full one, and the apply job's note for every drafted answer.
 */
export const SPEED_NOTE: Record<DraftingSpeed, string> = {
  full: "Write this answer fuller: answer every part of the requirement in depth, with how TSI does the work, who does it, how often, and the results or proof the retrieved sources hold. Keep every statement cited, and add nothing the sources do not back.",
  standard: "Write this answer shorter and direct: a lead-in sentence that answers the requirement, then only what the buyer asked for. Keep the citations that still apply.",
};

/** The other speed: what one answer can be redrafted at. */
export const otherSpeed = (s: DraftingSpeed): DraftingSpeed => (s === "full" ? "standard" : "full");

export const SPEED_SAME = (s: DraftingSpeed) => `Nothing changed: answers on this RFP are already ${SPEED_WORDS[s]}.`;
