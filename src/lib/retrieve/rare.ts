import type { Db } from "@/lib/domain/db";
import { rawClient } from "./fts";
import { allowedIds, type SearchOptions } from "./search";

/**
 * D-153 (knowledge base plan step 7, after deep-recall's rare-term leg). Buyers name things the
 * other searches blur: "SOC 2 Type II", "PCI DSS", "Reg F", "Epic Resolute", "RFP 25-00116". The
 * word search splits them into common words (and drops "2"), and the meaning search smooths them
 * into the topic. This search pulls the distinctive terms out of the question, matches each as an
 * exact phrase, and keeps a term only when few entries carry it, since a rare exact match is the
 * cheapest strong signal there is. No model call.
 */

/** A term found in more usable entries than this says little and is dropped. */
export const RARE_MAX_ENTRIES = 12;

const STOP = new Set([
  "What", "Which", "When", "Where", "Why", "How", "Who", "Does", "Did", "Is", "Was", "The", "In", "On", "For", "After", "Before",
  "At", "A", "An", "Please", "Provide", "Describe", "Explain", "List", "Include", "Detail", "Identify", "Confirm", "If", "Do",
  "Are", "Can", "Will", "Your", "Our", "We", "I", "My", "Vendor", "Contractor", "Proposer", "Respondent", "Offeror", "Bidder",
  "January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December",
]);

/** The distinctive terms in a question: acronyms, codes, letter-and-digit tokens, capitalised phrases, quoted strings. */
export function rareTerms(question: string): string[] {
  const terms = new Set<string>();
  // An acronym or name followed by a short number or letter: "SOC 2", "Reg F", "Type II", "Level 1".
  for (const m of question.matchAll(/\b([A-Z][A-Za-z]{1,9})\s+(\d{1,4}|[A-Z]{1,3})\b(?![-\d])/g)) {
    if (!STOP.has(m[1])) terms.add(`${m[1]} ${m[2]}`);
  }
  for (const m of question.matchAll(/[A-Za-z0-9][\w./-]*\w/g)) {
    const w = m[0];
    if (w.length < 3 && !/^[A-Z]{2}$/.test(w)) continue;
    const acronym = /^[A-Z]{2,}[0-9]*$/.test(w) && !STOP.has(w);
    const mixed = /[a-z][A-Z]/.test(w);
    const code = /\d/.test(w) && /[A-Za-z]/.test(w);
    const joined = /[-_/]/.test(w) && w.length >= 5;
    if (acronym || mixed || code || joined) terms.add(w.replace(/\.$/, ""));
  }
  for (const m of question.matchAll(/\b([A-Z][a-z]+(?:\s+[A-Z][a-z]+)+)\b/g)) {
    const words = m[1].split(/\s+/).filter((w) => !STOP.has(w));
    if (words.length >= 2) terms.add(words.join(" "));
  }
  for (const m of question.matchAll(/["“']([^"”']{4,60})["”']/g)) terms.add(m[1].trim());
  return [...terms];
}

/** One term as an FTS5 phrase over the entry's title and body. */
function phrase(term: string): string | null {
  const words = term.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  return words.length ? `{title body} : "${words.join(" ")}"` : null;
}

/**
 * Ids of usable entries that carry the question's rare terms, best first: an entry scores 1/n for
 * each term n entries carry, and a pair of common terms that are rare together scores half that.
 */
export function rareSearch(db: Db, question: string, filters: Pick<SearchOptions, "lob" | "domains" | "trust" | "usableOnly">, limit = 20): string[] {
  const terms = rareTerms(question);
  if (!terms.length) return [];
  const allowed = allowedIds(db, filters);
  const stmt = rawClient(db).prepare(`SELECT content_item_id AS id FROM content_fts WHERE content_fts MATCH ?`);
  const carriers = (term: string): string[] => {
    const q = phrase(term);
    if (!q) return [];
    try {
      return (stmt.all(q) as Array<{ id: string }>).map((r) => r.id).filter((id) => allowed.has(id));
    } catch {
      return [];
    }
  };
  const score = new Map<string, number>();
  const common: Array<Set<string>> = [];
  for (const term of terms) {
    const ids = carriers(term);
    if (!ids.length) continue;
    if (ids.length <= RARE_MAX_ENTRIES) for (const id of ids) score.set(id, (score.get(id) ?? 0) + 1 / ids.length);
    else common.push(new Set(ids));
  }
  for (let i = 0; i < common.length; i++) {
    for (let j = i + 1; j < common.length; j++) {
      const both = [...common[i]].filter((id) => common[j].has(id));
      if (both.length && both.length <= RARE_MAX_ENTRIES) for (const id of both) score.set(id, (score.get(id) ?? 0) + 0.5 / both.length);
    }
  }
  return [...score.entries()].sort((a, b) => b[1] - a[1]).slice(0, limit).map(([id]) => id);
}
