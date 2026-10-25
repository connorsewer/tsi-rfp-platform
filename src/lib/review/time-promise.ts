/**
 * The expert page's promise of how long a reply takes (the expert page brief, from the unified UI
 * plan): reading at about 200 words a minute, plus a minute to reply, rounded to whole minutes.
 * A gate is one choice and a line; a question is a sentence or two.
 */
export function minutesToReply(kind: "review" | "question" | "gate", words = 0): number {
  if (kind === "gate") return 1;
  if (kind === "question") return 3;
  return Math.max(2, Math.round(words / 200) + 1);
}

export const aboutMinutes = (n: number) => `about ${n === 1 ? "1 minute" : `${n} minutes`}`;

export const wordCount = (text: string) => text.split(/\s+/).filter(Boolean).length;
