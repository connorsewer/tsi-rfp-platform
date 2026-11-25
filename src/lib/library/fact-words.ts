import type { GovernanceFlag } from "@/lib/domain/schema";
import type { FactCandidate, FactRow } from "@/lib/governance/numbers";

/**
 * D-051, D-551. The words a sentence uses when it states a registry fact. The Library facts check
 * sends a sentence to the fact checker only when it has a number and words of some fact
 * (`factKeywords`). The fact checker then matches the number to the closest fact among all facts
 * whose number is near. So a percentage in a sentence about collections could be read as
 * "Clearlake debt reduction" without the sentence ever naming Clearlake. A figure now states a
 * fact only when the words the fact checker read (the flag's `claim_text`) hold that fact's own words:
 * its label's words, its unit and their synonyms, less the words many facts share.
 * Pure, so the Library's client code can read it.
 */

/** Words a sentence uses when it states a registry fact in other words than its label. */
export const SYNONYMS: Record<string, string[]> = {
  headcount: ["employees", "employee", "workforce", "team members"],
  sites: ["offices", "locations", "centers", "centres", "facilities", "sites"],
  agents: ["agents", "representatives", "collectors", "seats"],
  receivables: ["receivables", "under management"],
  recovered: ["recovered", "recoveries"],
  revenue: ["revenue", "revenues"],
  attorney: ["attorneys", "attorney", "law firms"],
};

/**
 * More words that name a fact, read only once the fact checker has matched a figure to it. Too common to
 * send a sentence to the fact checker on their own ("people"), so the sentence filter leaves them out.
 */
const NAMES_TOO: Record<string, string[]> = {
  headcount: ["employs", "employed", "staff", "people", "personnel", "headcount"],
};

/** Label words too common in answers to say a sentence states that fact. */
export const LABEL_STOP = new Set(["company", "operational", "scale", "annual", "macro", "monthly", "network", "partner", "data", "sets", "cost", "time", "payment", "appeal", "debt", "reduction", "healthcare", "outstanding", "epic", "penetration", "denial", "retail", "managed"]);

/**
 * A word more facts than this use names none of them: "percent" is the unit of many facts, so a
 * sentence with "percent" in it does not say which one it states.
 */
const SHARED_MAX = 2;

type Numeric = Pick<FactRow, "label" | "unit" | "value_number">;

/** One fact's words: its label's words and unit, and their synonyms (and, to name it, `NAMES_TOO`). */
function wordsOf(f: Numeric, naming = false): string[] {
  const out = new Set<string>();
  for (const w of `${f.label} ${f.unit ?? ""}`.toLowerCase().split(/[^a-z]+/).filter((w) => w.length > 3 && !LABEL_STOP.has(w))) {
    out.add(w);
    for (const s of SYNONYMS[w] ?? []) out.add(s);
    if (naming) for (const s of NAMES_TOO[w] ?? []) out.add(s);
  }
  return [...out];
}

/** Keywords for every numeric registry fact: the sentence filter's words (D-051). */
export function factKeywords(facts: FactCandidate[]): string[] {
  return [...new Set(facts.filter((f) => f.fact.value_number !== null).flatMap((f) => wordsOf({ ...f.fact, label: f.label })))];
}

/**
 * A word's stem, so "overturned" names "overturn" and "site" names "sites": a closing "ing", "ed" or "s" goes
 * while four letters stay. The words are then matched at the start of a word in the text.
 */
const stem = (w: string) => w.replace(/(?:ing|ed|s)$/, (end, at: number) => (at >= 4 ? "" : end));

/** Per fact label (lower case), the words that say a sentence states that fact and few others. Empty when it has none. */
export function ownWords(facts: FactCandidate[]): Map<string, string[]> {
  const numeric = facts.filter((f) => f.fact.value_number !== null);
  const per = numeric.map((f) => [f.label.toLowerCase(), [...new Set(wordsOf({ ...f.fact, label: f.label }, true).map(stem))]] as const);
  const uses = new Map<string, number>();
  for (const [, words] of per) for (const w of words) uses.set(w, (uses.get(w) ?? 0) + 1);
  return new Map(per.map(([label, words]) => [label, words.filter((w) => (uses.get(w) ?? 0) <= SHARED_MAX)]));
}

const escape = (w: string) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** True when a word of the text starts with one of the fact's own word stems, or the fact has none to look for. */
export function namesFact(text: string, own: readonly string[] | undefined): boolean {
  if (!own || own.length === 0) return true;
  return new RegExp(`\\b(?:${own.map(escape).join("|")})`, "i").test(text);
}

/**
 * The figure flags whose words name the fact they were matched to (D-551). A flag that matched a
 * figure to a fact its words do not name is left out, flag and link alike, so the answer and the
 * fact's count agree. `labelOf` gives a fact id's label; a fact the registry no longer holds keeps its flags.
 */
export function namedFlags(flags: GovernanceFlag[], own: Map<string, string[]>, labelOf: (fact_id: string) => string | undefined): GovernanceFlag[] {
  return flags.filter((f) => {
    if (f.kind !== "number_check" || !f.fact_id) return true;
    const label = labelOf(f.fact_id);
    return !label || namesFact(f.claim_text, own.get(label.toLowerCase()));
  });
}
