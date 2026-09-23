/**
 * A filename that arrived from outside (a browser upload, an email attachment) keeps its words
 * (BR-007) but loses any path, so it can never write outside its folder. Pure string work.
 */
export function safeFilename(name: string | null | undefined): string {
  const last = (name ?? "").split(/[\\/]/).pop() ?? "";
  const base = last.replace(/[\u0000-\u001f\u007f]/g, "").trim();
  return base && base !== "." && base !== ".." ? base : "unnamed file";
}
