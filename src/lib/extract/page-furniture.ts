/**
 * D-347: which passages the first read called furniture may stay off the requirements list. The read
 * judges furniture by itself and has put a cover page's title, solicitation number and submission
 * deadline there, where no row shows them. A passage it calls furniture stays off only when its words
 * or its place say furniture: a page number, a footer with "Page N of M", words repeated on other
 * pages, or a table of contents. Any other passage becomes a row a person sees.
 */

const PAGE_NUMBER = /^(page\s*)?(\d{1,4}|[ivxl]{1,6})(\s*(of|\/)\s*\d{1,4})?$/i;
const PAGE_OF = /\bpage\s+\d{1,4}\s*(of|\/)\s*\d{1,4}\s*$/i;
const CONTENTS = /^(table\s+of\s+)?contents(\s+page\s*#?)?:?$/i;
/** A contents line: words, dot or underscore leaders, a page number. */
const LEADERS = /(\.{3,}|…|_{3,}|(\.\s){3,})[.…_\s]*\d{1,4}\s*$/;

/** Short enough to be a header or footer. */
const SHORT = 120;

const key = (text: string) => text.replace(/\d+/g, "#").replace(/\s+/g, " ").trim().toLowerCase();

export interface FurnitureCandidate {
  text: string;
  page: number | null;
}

/** Of the passages the first read called furniture, the ones whose words or place say so. */
export function staysFurniture<P extends FurnitureCandidate>(all: readonly P[], calledFurniture: (p: P) => boolean): Set<P> {
  const contentsPages = new Set(all.filter((p) => p.page != null && CONTENTS.test(p.text.trim())).map((p) => p.page));
  const pagesOf = new Map<string, Set<number | null>>();
  for (const p of all) {
    if (p.text.length > SHORT) continue;
    const k = key(p.text);
    if (!pagesOf.has(k)) pagesOf.set(k, new Set());
    pagesOf.get(k)!.add(p.page);
  }
  const stays = new Set<P>();
  for (const p of all) {
    if (!calledFurniture(p)) continue;
    const t = p.text.trim();
    const short = t.length <= SHORT;
    if (
      PAGE_NUMBER.test(t) ||
      CONTENTS.test(t) ||
      LEADERS.test(t) ||
      (p.page != null && contentsPages.has(p.page)) ||
      (short && PAGE_OF.test(t)) ||
      (short && (pagesOf.get(key(t))?.size ?? 0) > 1)
    )
      stays.add(p);
  }
  return stays;
}
