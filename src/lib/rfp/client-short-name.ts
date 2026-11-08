/**
 * D-415. The client's short name is stored as it reads inside a sentence: "the City", "FAU",
 * "St. Louis". These are the only places that change it for where it stands, so a sentence that
 * starts with it, a page header and the client-line matchers all read it the same way.
 */

const THE = /^the\s+/i;

/** Where the short name stands: inside a sentence, at its start, or alone in a page header. */
export type ShortNamePlace = "sentence" | "start" | "header";

/**
 * The short name for where it stands. "the City" reads "The City" at a sentence's start and "City"
 * in a header; "FAU" and "St. Louis" read the same everywhere.
 */
export function shortNameAs(short: string, at: ShortNamePlace): string {
  const s = short.trim();
  if (!s) return "";
  if (at === "header") return s.replace(THE, "") || s;
  if (at === "start") return s[0].toUpperCase() + s.slice(1);
  return s;
}

/** Only capitals (and figures or marks): "FAU", "RIHCA", "NYC DOF". */
const allCapitals = (s: string) => /\p{Lu}/u.test(s) && !/\p{Ll}/u.test(s);

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The words that name the client by its short name, as whole words in their own capitals: "City"
 * in "the City" names the client, "a city" and "Cityscape" do not. A short name stored with "the"
 * needs its "the" ("The City's office"), so "Kansas City" and "City staff" are not the client. An
 * all-capital short name ("FAU") matches in any case, unless `ownCase` asks for its capitals too
 * (D-396's figure check, where "fau-lt" must not name FAU). Null when there is no short name.
 */
export function shortNamePattern(short: string | null | undefined, ownCase = false): RegExp | null {
  const s = (short ?? "").trim().replace(/\s+/g, " ");
  const bare = s.replace(THE, "");
  if (!bare) return null;
  const words = escape(bare).replace(/ /g, "\\s+");
  const the = THE.test(s) ? "[Tt]he\\s+" : "";
  return new RegExp(`(?<![\\p{L}\\p{N}])${the}${words}(?![\\p{L}\\p{N}])`, allCapitals(bare) && !ownCase ? "iu" : "u");
}

/** Whether these words name the client by its short name. */
export function shortNameIn(short: string | null | undefined, text: string): boolean {
  return !!shortNamePattern(short)?.test(text);
}
