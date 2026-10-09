import { clip } from "@/lib/text/clip";

/**
 * Writer view W2, part 3: the bar over words a writer selects on the Document. Each act is one
 * the app already has, aimed at the passage: Tighten and Our voice revise the answer with a note
 * (D-115), Ask an expert drafts a question about it, and Ask opens with it as context.
 */

/** How much of a selection an act carries. A paragraph or two; past that it is the whole answer. */
export const PASSAGE_CHARS = 600;

/** The fewest characters worth a bar: a word, not a stray click. */
export const MIN_PASSAGE = 3;

/** The selected words as one line: runs of space and line breaks folded, clipped to the passage length. */
export function passageOf(selected: string): string | null {
  const t = selected.replace(/\s+/g, " ").trim();
  return t.length >= MIN_PASSAGE ? clip(t, PASSAGE_CHARS) : null;
}

export type PassageAct = "tighten" | "voice";

export const PASSAGE_ACTS: Record<PassageAct, { label: string; running: string; title: string }> = {
  tighten: { label: "Tighten", running: "Tightening", title: "Say the selected words in fewer, keeping every fact and citation. Writes the next version; Undo puts this one back." },
  voice: { label: "Our voice", running: "Rewriting", title: "Rewrite the selected words plainly, as TSI speaking to the buyer. Writes the next version; Undo puts this one back." },
};

/** The note a revision carries for the passage: what to change, the words, and that the rest stays. */
export function passageNote(act: PassageAct, passage: string): string {
  const ask =
    act === "tighten"
      ? "Tighten this passage: say the same thing in fewer words. Keep every fact, figure and citation in it."
      : "Rewrite this passage in TSI's voice: plain, direct and active, speaking to the buyer as the bidder (we), with no filler or hedging. Keep every fact, figure and citation in it.";
  return `${ask}\n\n"${passage}"\n\nLeave the rest of the answer as it is.`;
}

/** What an expert question starts from: the passage, with room for what the writer needs to know. */
export const expertPrefill = (passage: string) => `About this passage in our answer: "${passage}"\n\n`;

/** The first question Ask's composer holds for "Cite it": never sent on its own. */
export const citePrompt = "Find a library source that backs the selected words, and show me where it says so.";

/** The expert the bar names: "Ask Ryan" for the person questions on this subject go to today. */
export const askExpertLabel = (name: string | null) => (name ? `Ask ${name.split(/\s+/)[0]}` : "Ask an expert");
