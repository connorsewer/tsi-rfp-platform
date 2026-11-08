import { issuerNamedIn } from "./inbox";
import { shortNameIn } from "@/lib/rfp/client-short-name";
import { jaccard, shingles } from "@/lib/retrieve/refine-similarity";

/**
 * D-226 step 3. Client wording stays on the RFP. When an approved answer the library would take
 * as an entry's next version names the client, its general changes still carry and the lines
 * naming the client don't. A sentence that names the client and rewords one of the entry's own
 * sentences keeps the entry's sentence; one with no counterpart in the entry is left out. An
 * answer written for the client throughout is held for a person. Pure, so the carry and the line
 * under the answer share one reading.
 */

/** A client-named sentence at or above this overlap with an entry sentence is that sentence, reworded for the client. */
const SAME_SENTENCE = 0.4;

/** Past this share of the answer's sentences naming the client, it was written for that client: a person decides. */
const ONE_CLIENT_SHARE = 0.5;

export type ClientSplit =
  /** No sentence names the client. */
  | { kind: "general" }
  /** The general text, with the client's lines out. `out` counts the sentences left out or put back to the entry's words. */
  | { kind: "split"; text: string; out: number; client: string }
  /** Nothing but the client's lines changed, or the answer is written for the client throughout. */
  | { kind: "held"; client: string };

/** A line's sentences, each with the space after it, so joining them gives the line back. */
const sentencesOf = (line: string) => line.split(/(?<=[.!?]["”)]?\s+)(?=[A-Z0-9"“(])/);

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/** The client's names: its full names (the issuer, a buyer an answer named) and the short name a person set. */
export interface ClientNames {
  full: readonly string[];
  short?: string | null;
}

/**
 * Which of the client's names the text uses. A full name matches in any case, or by a distinctive
 * word of it ("Maricopa"). D-415: the short name matches as `shortNamePattern` reads it, in its own
 * capitals and with its "the", so "the City" names the client and "a city" or "Kansas City" does not.
 */
export function clientNamedIn(names: ClientNames, text: string): string | null {
  for (const n of names.full) if (n.trim() && issuerNamedIn(n, text)) return n;
  const short = names.short?.trim();
  // The issuer's full name above already finds "Maricopa" in any case; the short name stays exact, so "Louis leads" is not St. Louis.
  return short && shortNameIn(short, text) ? short : null;
}

export function splitClientLines(entry: string, answer: string, names: ClientNames): ClientSplit {
  const client = clientNamedIn(names, answer);
  if (!client) return { kind: "general" };
  const entrySentences = entry.split("\n").flatMap(sentencesOf).map((s) => s.trim()).filter(Boolean);
  const entrySet = new Set(entrySentences.map(norm));
  const entryShingles = entrySentences.map((s) => ({ s, sh: shingles(s) }));
  let total = 0;
  let out = 0;
  // Each of the entry's sentences comes back once, however many client lines reworded it.
  const used = new Set<string>();
  const lines = answer.split("\n").map((line) => {
    const kept = sentencesOf(line).flatMap((piece) => {
      const s = piece.trim();
      if (!s) return [piece];
      total++;
      if (!clientNamedIn(names, s) || entrySet.has(norm(s))) return [piece];
      out++;
      const sh = shingles(s);
      let best: { s: string; score: number } | null = null;
      for (const e of entryShingles) {
        if (used.has(e.s) || clientNamedIn(names, e.s)) continue;
        const score = jaccard(sh, e.sh);
        if (score >= SAME_SENTENCE && (!best || score > best.score)) best = { s: e.s, score };
      }
      if (!best) return [];
      used.add(best.s);
      return [best.s + piece.slice(piece.trimEnd().length)];
    });
    return { line, text: kept.join("").trimEnd(), emptied: kept.length === 0 && line.trim() !== "" };
  });
  if (!total || out / total > ONE_CLIENT_SHARE) return { kind: "held", client };
  const text = lines
    .filter((l) => !l.emptied)
    .map((l) => l.text)
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  // Only the client's lines changed: the entry's words already hold what is general.
  if (norm(text) === norm(entry) || clientNamedIn(names, text)) return { kind: "held", client };
  return { kind: "split", text, out, client };
}
