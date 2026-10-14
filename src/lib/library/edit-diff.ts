import { diffWords } from "diff";
import type { DiffPart } from "@/lib/export/changes-view";

/** A change longer than this is a rewrite, not an edit that recurs. */
const MAX_CHANGE_CHARS = 400;
/** Words of context an added phrase is anchored to, so it can be placed in the entry. */
const ANCHOR_WORDS = 3;
/** Unchanged words between two changed runs that still make them one change. */
const BRIDGE_WORDS = 2;
/** Words of the entry shown on either side of a change. */
const CONTEXT_WORDS = 12;

export interface EditChange {
  /** The drafted words, as they read in the library entry. */
  from: string;
  /** What people changed them to. Empty when they took the words out. */
  to: string;
}

export const squash = (s: string) => s.replace(/\s+/g, " ").trim();
const wordsOf = (s: string) => squash(s).split(" ").filter(Boolean);
/** Two phrases that differ only in case, spacing or punctuation are the same phrase. */
export const bare = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Takes off the words both ends share, so "24/7 from" to "from 8 to 8 from" reads "24/7" to "from 8 to 8". */
function trimShared(from: string, to: string): [string, string] {
  const a = wordsOf(from);
  const b = wordsOf(to);
  let start = 0;
  let end = 0;
  while (a.length - start - end > 1 && b.length - start - end > 1 && a[start] === b[start]) start++;
  while (a.length - start - end > 1 && b.length - start - end > 1 && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  return [a.slice(start, a.length - end).join(" "), b.slice(start, b.length - end).join(" ")];
}

/** Two runs of words with a space between, unless the second opens on punctuation (", reviewed"). */
const joinWords = (a: string, b: string) => squash(/^[,.;:!?)]/.test(b) ? `${a}${b}` : `${a} ${b}`);

/** The phrase as whole words, with any run of spaces or line breaks between them. */
function phrasePattern(phrase: string, lead = ""): RegExp {
  return new RegExp(`${lead}(?<![\\p{L}\\p{N}])${wordsOf(phrase).map(escape).join("\\s+")}(?![\\p{L}\\p{N}])`, "gu");
}

/**
 * The changes between a drafted answer and the words a person left, one per changed run. An
 * added phrase with nothing taken out is anchored to the words before it (or after it, at the
 * start), so every change reads as "these words became those".
 */
export function editChanges(drafted: string, edited: string): EditChange[] {
  const out: EditChange[] = [];
  let del = "";
  let add = "";
  let before = "";
  let open = false;
  const flush = (after: string) => {
    if (!open) return;
    let from = squash(del);
    let to = squash(add);
    del = add = "";
    open = false;
    [from, to] = trimShared(from, to);
    if (!from) {
      const pre = wordsOf(before).slice(-ANCHOR_WORDS).join(" ");
      const post = wordsOf(after).slice(0, ANCHOR_WORDS).join(" ");
      if (pre) [from, to] = [pre, joinWords(pre, to)];
      else if (post) [from, to] = [post, joinWords(to, post)];
      else return;
    }
    if (bare(from) === bare(to) || from.length > MAX_CHANGE_CHARS || to.length > MAX_CHANGE_CHARS) return;
    out.push({ from, to });
  };
  const parts = diffWords(drafted, edited);
  parts.forEach((p, i) => {
    const next = parts[i + 1];
    if (p.added) {
      add += p.value;
      open = true;
    } else if (p.removed) {
      del += p.value;
      open = true;
    } else if (open && next && (next.added || next.removed) && wordsOf(p.value).length <= BRIDGE_WORDS) {
      // A word or two left alone between two changed runs: one change, as a person reads it.
      del += p.value;
      add += p.value;
    } else {
      flush(p.value);
      before = p.value;
    }
  });
  flush("");
  return out;
}

/**
 * The entry's words with the change made everywhere the drafted phrase appears; the same words
 * when it doesn't. A lone plain word ("will", "the") that the entry uses more than once can't
 * say which one people meant, so it is left alone too.
 */
export function applyChange(body: string, change: EditChange): string {
  const pattern = phrasePattern(change.from);
  const hits = body.match(pattern)?.length ?? 0;
  if (!hits || (hits > 1 && wordsOf(change.from).length === 1 && !/\d/.test(change.from))) return body;
  // Taking words out takes one space with them, so no gap is left behind.
  if (!change.to) return body.replace(phrasePattern(change.from, "[ \\t]?"), "");
  return body.replace(pattern, () => change.to);
}

/** The entry's words against the changed words, trimmed to a few words either side of each change. */
export function changeParts(before: string, after: string): DiffPart[] {
  const parts: DiffPart[] = diffWords(before, after).map((d, i, all) => {
    const kind = d.added ? "add" : d.removed ? "del" : "same";
    // Struck words would run straight into the new ones ("We deliverat least").
    const gap = kind === "del" && all[i + 1]?.added && !/\s$/.test(d.value) ? " " : "";
    return { kind, text: d.value + gap };
  });
  return parts.map((p, i) => {
    if (p.kind !== "same") return p;
    const w = p.text.split(/(\s+)/);
    const words = w.filter((x) => x.trim()).length;
    const first = i === 0;
    const last = i === parts.length - 1;
    if (first && words > CONTEXT_WORDS) return { ...p, text: `…${tail(p.text, CONTEXT_WORDS)}` };
    if (last && words > CONTEXT_WORDS) return { ...p, text: `${head(p.text, CONTEXT_WORDS)}…` };
    if (!first && !last && words > CONTEXT_WORDS * 2) return { ...p, text: `${head(p.text, CONTEXT_WORDS)} … ${tail(p.text, CONTEXT_WORDS)}` };
    return p;
  });
}

const head = (text: string, n: number) => text.match(new RegExp(`^\\s*(?:\\S+\\s+){0,${n - 1}}\\S+`))?.[0] ?? text;
const tail = (text: string, n: number) => text.match(new RegExp(`\\S+(?:\\s+\\S+){0,${n - 1}}\\s*$`))?.[0] ?? text;
