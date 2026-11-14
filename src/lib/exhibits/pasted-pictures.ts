/**
 * D-459: what a paste or a drop into the answer editor carries for pictures. Pure, so it is tested
 * without a browser; `components/exhibits/editor-pictures.tsx` acts on it.
 */

/** "1 picture did not come in. Use Picture to add it." / "2 pictures … to add them." */
export function missedLine(n: number): string {
  return n === 1 ? "1 picture did not come in. Use Picture to add it." : `${n} pictures did not come in. Use Picture to add them.`;
}

/**
 * What a paste or drop carries for pictures: the picture files it holds alone (one copied picture),
 * or how many pictures came with words, which the browser cannot read (Word points at its own files).
 */
export function pastedPictures(data: { files: readonly File[]; html: string; text: string }): { files: File[]; missed: number } {
  const files = data.files.filter((f) => f.type.startsWith("image/"));
  // Word writes each picture twice, once for old Word inside a comment; only the plain <img> counts.
  const html = data.html.replace(/<!--[\s\S]*?-->/g, "").replace(/<style[\s\S]*?<\/style>/gi, "");
  const imgs = html.match(/<img\b/gi)?.length ?? 0;
  const words = (data.html ? html.replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ") : data.text).trim();
  if (files.length && !words) return { files, missed: 0 };
  return { files: [], missed: imgs || (words ? 0 : files.length) };
}
