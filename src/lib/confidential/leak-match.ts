/**
 * D-494: whether words that were blacked out can still be read on a page. Used on what the OCR engine
 * reads back off the finished pictures and on the finished file's own text, so it must survive the
 * engine's misreads: it compares letters and digits only and allows a few wrong characters. A phone
 * number is compared by its digits and an email by the part before the "@". It errs toward "readable":
 * a false alarm costs a person one look, a miss costs a leak.
 */

/** Letters and digits only, lower case, accents taken off ("Æ" is "ae"). */
export function lettersAndDigits(s: string): string {
  return s
    .replace(/[Ææ]/g, "ae")
    .replace(/[Œœ]/g, "oe")
    .replace(/ß/g, "ss")
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "");
}

const digitsOf = (s: string) => s.replace(/\D+/g, "");

/** Below this many letters and digits, words cannot be searched for safely: they would be found everywhere, or nowhere. */
export const MIN_CHECKABLE = 4;

/**
 * How many wrong characters a match of `n` letters and digits may have: none up to 5, then one, then
 * about one in seven from 14. Not one at 5: common words sit one letter from short names ("every" and
 * "Avery"), and a false alarm refuses the whole copy.
 */
export const allowedEdits = (n: number) => (n < 6 ? 0 : Math.max(1, Math.floor(n / 7)));

/**
 * The fewest edits that turn `needle` into some run of `hay` (Sellers' approximate substring match).
 * Stops early once every column is past `cap`, and then answers `cap + 1`.
 */
export function nearestEdits(hay: string, needle: string, cap: number): number {
  const m = needle.length;
  if (!m) return 0;
  let prev = new Array<number>(m + 1);
  let cur = new Array<number>(m + 1);
  for (let i = 0; i <= m; i++) prev[i] = i;
  let best = prev[m];
  for (let j = 1; j <= hay.length; j++) {
    cur[0] = 0;
    const c = hay.charCodeAt(j - 1);
    for (let i = 1; i <= m; i++) {
      const sub = prev[i - 1] + (needle.charCodeAt(i - 1) === c ? 0 : 1);
      cur[i] = Math.min(sub, prev[i] + 1, cur[i - 1] + 1);
    }
    if (cur[m] < best) best = cur[m];
    if (best === 0) return 0;
    [prev, cur] = [cur, prev];
  }
  return best > cap ? cap + 1 : best;
}

export type WordsKind = "phone" | "email" | "words";

/** What kind of words these are, which sets how they are compared. */
export function kindOf(words: string): WordsKind {
  const t = words.trim();
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(t)) return "email";
  const digits = digitsOf(t);
  if (digits.length >= 7 && /^[\d\s().+\-x/]+$/i.test(t)) return "phone";
  return "words";
}

/** Whether `words` can be searched for at all (`MIN_CHECKABLE` letters and digits, or 7 digits for a phone number). */
export function checkable(words: string): boolean {
  const kind = kindOf(words);
  if (kind === "phone") return digitsOf(words).length >= 7;
  return lettersAndDigits(words).length >= MIN_CHECKABLE;
}

/** Whether `words` can be read in `text`: exactly (case and spacing aside), or near enough to be the engine misreading them. */
export function readableIn(words: string, text: string): boolean {
  if (text.toLowerCase().includes(words.trim().toLowerCase())) return true;
  const kind = kindOf(words);
  if (kind === "phone") {
    const need = digitsOf(words);
    return nearestEdits(digitsOf(text), need, 1) <= (need.length >= 10 ? 1 : 0);
  }
  const hay = lettersAndDigits(text);
  if (kind === "email") {
    const local = lettersAndDigits(words.split("@")[0]);
    if (nearestEdits(hay, local, allowedEdits(local.length)) <= allowedEdits(local.length)) return true;
  }
  const need = lettersAndDigits(words);
  const cap = allowedEdits(need.length);
  return nearestEdits(hay, need, cap) <= cap;
}
