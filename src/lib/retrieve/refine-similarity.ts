export function normalize(text: string): string {
  return text
    .toLowerCase()
    .replace(/&amp;/g, "&")
    .replace(/[^a-z0-9%$&]+/g, " ")
    .trim();
}

/**
 * Word pairs. Pairs rather than triples because one changed word in a 40-word answer already
 * drops trigram similarity to about 0.5, below where a rewording should still reach Jev.
 * A text shorter than `k` words is one shingle.
 */
export function shingles(text: string, k = 2): Set<string> {
  const words = normalize(text).split(" ").filter(Boolean);
  const out = new Set<string>();
  if (words.length < k) {
    if (words.length) out.add(words.join(" "));
    return out;
  }
  for (let i = 0; i + k <= words.length; i++) out.add(words.slice(i, i + k).join(" "));
  return out;
}

export const wordCount = (text: string) => normalize(text).split(" ").filter(Boolean).length;

export function jaccard(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  const [small, large] = a.size < b.size ? [a, b] : [b, a];
  let both = 0;
  for (const s of small) if (large.has(s)) both++;
  return both / (a.size + b.size - both);
}

function fnv(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  return h >>> 0;
}

const BANDS = 25;
const ROWS = 4;
const SEEDS = Array.from({ length: BANDS * ROWS }, (_, i) => [fnv(`a${i}`) | 1, fnv(`b${i}`)] as const);

function minhash(set: Set<string>): number[] {
  const sig = new Array<number>(SEEDS.length).fill(0xffffffff);
  for (const s of set) {
    const h = fnv(s);
    for (let i = 0; i < SEEDS.length; i++) {
      const v = (Math.imul(h, SEEDS[i][0]) + SEEDS[i][1]) >>> 0;
      if (v < sig[i]) sig[i] = v;
    }
  }
  return sig;
}

/**
 * Candidate pairs by locality-sensitive hashing: 25 bands of 4 rows catch pairs from about 0.45
 * similarity up, without comparing every pair (3,500 answers would be six million).
 */
export function candidatePairs(sets: Map<string, Set<string>>): Array<[string, string]> {
  const buckets = new Map<string, string[]>();
  for (const [id, set] of sets) {
    if (!set.size) continue;
    const sig = minhash(set);
    for (let b = 0; b < BANDS; b++) {
      const key = `${b}:${sig.slice(b * ROWS, b * ROWS + ROWS).join(",")}`;
      const bucket = buckets.get(key);
      if (bucket) bucket.push(id);
      else buckets.set(key, [id]);
    }
  }
  const pairs = new Set<string>();
  for (const ids of buckets.values()) {
    if (ids.length < 2 || ids.length > 200) continue; // a 200-wide bucket is boilerplate, not a duplicate
    for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) pairs.add(ids[i] < ids[j] ? `${ids[i]}|${ids[j]}` : `${ids[j]}|${ids[i]}`);
  }
  return [...pairs].map((p) => p.split("|") as [string, string]);
}
