/**
 * What the panel needs to draw a Word copy's link, kept apart from the reads
 * that make it so the panel loads none of them.
 */

/** One download link `word_copy` hands the person: where, its name, and what it holds as of the call. */
export interface WordCopy {
  href: string;
  label: string;
  holds: string;
}

/** The routes a Word copy link may point at. The panel draws no other, whatever a stored turn says. */
export const WORD_COPY_HREF = /^\/rfps\/[A-Za-z0-9-]+\/(export\/word(\?copy=approved)?|drafting\/proposal\/file|requirements\/gates-export\?send=[A-Za-z0-9-]+&department=[A-Za-z0-9-]+&format=(xlsx|docx))$/;

/** The tools whose result is a download link the panel draws: a Word copy, and the gates of one send to a department (D-409). */
export const DOWNLOAD_TOOLS = new Set(["word_copy", "gates_file"]);

/** The link from a `word_copy` result, when it is one the panel may draw. */
export function wordCopyOf(output: unknown): WordCopy | null {
  const o = output as { ok?: unknown; word_copy?: Partial<WordCopy>; gates_file?: Partial<WordCopy> } | null | undefined;
  const c = o?.word_copy ?? o?.gates_file;
  if (!c || typeof c.href !== "string" || typeof c.label !== "string" || typeof c.holds !== "string" || !WORD_COPY_HREF.test(c.href)) return null;
  return { href: c.href, label: c.label, holds: c.holds };
}
