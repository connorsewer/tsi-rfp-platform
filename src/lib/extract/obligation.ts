/**
 * D-208. A row read as boilerplate asks nothing of the response, so it has no answer, no gate and
 * no line on the compliance matrix. Where its own words tell the bidder what to do, it may be an
 * instruction the read took for background, and a row that slips out there is never seen again.
 * These words mark it for a person to confirm its kind (the "Confirm kind" mark, `second_read_kind`).
 * A plain check, not a model call: it only asks a person, so a miss costs a click and a hit costs none.
 *
 * "shall" alone is left out: contracts use it for what the buyer promises ("the University shall pay").
 */

const BIDDER = "(?:bidders?|proposers?|respondents?|vendors?|offerors?|contractors?|firms?|submitters?|applicants?)";

const PATTERNS: RegExp[] = [
  /\bmust\b/i,
  new RegExp(`\\b${BIDDER}\\s+(?:will|shall|agrees?\\s+to|are\\s+required|is\\s+required|are\\s+responsible|is\\s+responsible)\\b`, "i"),
  /\b(?:is|are)\s+required\s+to\b/i,
  /\b(?:is|are)\s+required\b/i,
  /\bfailure\s+to\b/i,
];

/**
 * D-221. Words that introduce what follows and end there: "The Contractor shall:", "Compensation
 * may be based on:". Short, so a paragraph that happens to end on a colon stays what it was read as.
 */
export function readsAsLeadIn(text: string): boolean {
  const t = text.trim();
  return t.length > 0 && t.length <= 200 && t.endsWith(":");
}

/** The sentence that reads as an obligation on the bidder, cut to 120 characters, or null when there is none. */
export function obligationPhrase(text: string): string | null {
  for (const p of PATTERNS) {
    const hit = p.exec(text);
    if (!hit) continue;
    const from = Math.max(text.lastIndexOf(".", hit.index), text.lastIndexOf("\n", hit.index)) + 1;
    const rest = text.slice(hit.index);
    const to = hit.index + (rest.search(/[.!?\n]/) === -1 ? rest.length : rest.search(/[.!?\n]/) + 1);
    const sentence = text.slice(from, to).replace(/\s+/g, " ").trim();
    return sentence.length > 120 ? `${sentence.slice(0, 120).trimEnd()}…` : sentence;
  }
  return null;
}
