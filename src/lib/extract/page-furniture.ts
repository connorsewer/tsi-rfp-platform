/**
 * D-347: which passages the first read called furniture may stay off the requirements list. The read
 * judges furniture by itself and has put a cover page's title, solicitation number and submission
 * deadline there, where no row shows them. A passage it calls furniture stays off only when its words
 * or its place say furniture: a page number, a footer with "Page N of M", words repeated on other
 * pages, or a table of contents. Any other passage becomes a row a person sees.
 */

const PAGE_NUMBER = /^(page\s*)?(\d{1,4}|[ivxl]{1,6})(\s*(of|\/)\s*\d{1,4})?$/i;
/** A footer: "Page N of M" after nothing but capitalised words, numbers and marks ("Rev. April 2025 Page 1 of 7"). */
const FOOTER = /^([^a-z\s]\S*\s+)*(Page|PAGE|page)\s+\d{1,4}\s*(of|\/)\s*\d{1,4}$/;
const CONTENTS = /^(table\s+of\s+)?contents(\s+page\s*#?)?$/i;
/** A contents line: words, then dot leaders or ellipses, then a page number. */
const LEADERS = /(\.{4,}|…{2,}|(\.\s){4,})[.…\s]*\d{1,4}$/;
/** On a contents page: a line that ends in a page number, or a title with no sentence in it. */
const CONTENTS_LINE = (t: string) => /\s\d{1,4}$/.test(t) || !/[.!?:;]$/.test(t);

/** Short enough to be a header, a footer or a contents line. */
const SHORT = 120;
/** A header repeated on this many pages is the file's own, like the reader's rule (pdf-layout.ts). */
const REPEATS = 3;

/** A line's words with a page number at its end taken off, so "Section 2 Page 4" and "Section 2 Page 5" match. */
const key = (text: string) =>
  text
    .replace(/(\bpage\s*)?\d{1,4}(\s*(of|\/)\s*\d{1,4})?$/i, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();

export interface FurnitureCandidate {
  text: string;
  page: number | null;
}

/**
 * Of the passages the first read called furniture, the ones whose words or place say so. A repeated
 * header's first copy still becomes a row, so a line that only looks repeated (a deadline the
 * schedule says again) is never lost.
 */
export function staysFurniture<P extends FurnitureCandidate>(all: readonly P[], calledFurniture: (p: P) => boolean): Set<P> {
  const contentsPages = new Set(all.filter((p) => p.page != null && CONTENTS.test(p.text.trim())).map((p) => p.page));
  const pagesOf = new Map<string, Set<number>>();
  for (const p of all) {
    if (p.page == null || p.text.length > SHORT) continue;
    const k = key(p.text);
    if (!pagesOf.has(k)) pagesOf.set(k, new Set());
    pagesOf.get(k)!.add(p.page);
  }
  const firstSeen = new Set<string>();
  const stays = new Set<P>();
  for (const p of all) {
    const t = p.text.trim();
    const short = t.length <= SHORT;
    const k = key(t);
    const repeated = short && p.page != null && (pagesOf.get(k)?.size ?? 0) >= REPEATS && k !== "";
    const first = repeated && !firstSeen.has(k);
    if (repeated) firstSeen.add(k);
    if (!calledFurniture(p)) continue;
    if (
      PAGE_NUMBER.test(t) ||
      CONTENTS.test(t) ||
      (short && FOOTER.test(t)) ||
      (t.length <= 2 * SHORT && LEADERS.test(t)) ||
      (short && p.page != null && contentsPages.has(p.page) && CONTENTS_LINE(t)) ||
      (repeated && !first)
    )
      stays.add(p);
  }
  return stays;
}
