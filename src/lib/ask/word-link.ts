/**
 * WO-ask step 2 (S2d-2): what the panel needs to draw a Word copy's link, kept apart from the reads
 * that make it so the panel loads none of them. Pure.
 */

/** One download link `word_copy` hands the person: where, its name, and what it holds as of the call. */
export interface WordCopy {
  href: string;
  label: string;
  holds: string;
}

/** The routes a Word copy link may point at. The panel draws no other, whatever a stored turn says. */
export const WORD_COPY_HREF = /^\/rfps\/[A-Za-z0-9-]+\/(export\/word(\?copy=approved)?|drafting\/proposal\/file)$/;

/** The link from a `word_copy` result, when it is one the panel may draw. */
export function wordCopyOf(output: unknown): WordCopy | null {
  const c = (output as { ok?: unknown; word_copy?: Partial<WordCopy> } | null | undefined)?.word_copy;
  if (!c || typeof c.href !== "string" || typeof c.label !== "string" || typeof c.holds !== "string" || !WORD_COPY_HREF.test(c.href)) return null;
  return { href: c.href, label: c.label, holds: c.holds };
}
