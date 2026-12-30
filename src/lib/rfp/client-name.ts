/**
 * D-659. How a client's name stands in TSI's words, and whether some words name that client. A short
 * name is stored as it reads inside a sentence: "the City", "FAU". Pure, so the Library, the fact
 * check and the Word file share one reading.
 */

const GENERIC = new Set(["the", "of", "and", "for", "county", "city", "state", "department", "dept", "office", "agency", "authority", "district", "board", "commission", "services", "service", "health", "university", "college", "inc", "llc", "corp", "corporation", "company", "group", "public", "government", "division", "bureau"]);
/** Words a name writes small: "Department of Health". */
const SMALL = new Set(["the", "of", "and", "for"]);

const wordsOf = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().split(" ").filter(Boolean);

/** A name that is also ordinary words: only common ones ("Department of Health"), or "the" and one word ("the Hospital"). */
const isOrdinary = (words: string[]) => words.length > 0 && (words.every((w) => GENERIC.has(w)) || (words.length === 2 && words[0] === "the"));

const anyCase = (s: string) => s.replace(/[a-z]/g, (c) => `[${c.toUpperCase()}${c}]`);

/**
 * The pattern an ordinary name is read by, or null for any other name: the whole name, each main word
 * with its capital in the text, however the name is stored. "the city where they work" names nobody.
 * "The Hartford" may lose its "the" ("Hartford's callers"); "the City" may not ("Kansas City").
 */
export function ordinaryNamePattern(name: string): RegExp | null {
  const words = wordsOf(name);
  if (!isOrdinary(words)) return null;
  const parts = words.map((w) => (SMALL.has(w) ? anyCase(w) : w[0].toUpperCase() + anyCase(w.slice(1))));
  const whole = words.every((w) => GENERIC.has(w)) ? parts : parts.slice(1);
  return new RegExp(`(?<![A-Za-z0-9])${whole.join("[^A-Za-z0-9]+")}(?![A-Za-z0-9])`);
}

/** The name, when the text uses it whole or by a distinctive word, e.g. "Maricopa" in "Maricopa County"; else null. */
export function issuerNamedIn(issuer: string, text: string): string | null {
  const ordinary = ordinaryNamePattern(issuer);
  if (ordinary) return ordinary.test(text) ? issuer : null;
  const lower = ` ${wordsOf(text).join(" ")} `;
  const words = wordsOf(issuer);
  if (words.length && lower.includes(` ${words.join(" ")} `)) return issuer;
  return words.some((w) => w.length >= 4 && !GENERIC.has(w) && lower.includes(` ${w} `)) ? issuer : null;
}

const LEADING_THE = /^the\s+/i;

/** A client's name where it stands: "The City" at a sentence's start, "City" in a page header. A name without "the" never changes. */
export function clientAt(name: string, place: "start" | "header"): string {
  return name.trim().replace(LEADING_THE, place === "start" ? "The " : "");
}
