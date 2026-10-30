/**
 * D-337. A reply a send recorded (`replyFromFile`), split back into the person's own words and the file's
 * lines, for the writer's page. Null for a reply that did not come with a file. Kept apart from
 * expert-files.ts so the writer's pages read it without loading the file readers.
 */
export function splitFileReply(text: string): { typed: string; lines: Array<{ where: string; text: string }>; file_name: string } | null {
  const parts = text.split("\n\n");
  const sent = /^Sent the file (.+)\.$/.exec(parts.at(-1) ?? "");
  if (!sent) return null;
  const lines: Array<{ where: string; text: string }> = [];
  const typed: string[] = [];
  for (const p of parts.slice(0, -1)) {
    const m = /^(From page \d+|From the file): "([\s\S]*)"$/.exec(p);
    if (m) lines.push({ where: m[1], text: m[2] });
    else typed.push(p);
  }
  return { typed: typed.join("\n\n"), lines, file_name: sent[1] };
}

/** Where a line came from: its page when the file has pages, and its file's name when a reply has several (D-337b1). */
export function lineWhere(page: number | null, file_name: string | null): string {
  if (file_name) return page ? `From page ${page} of ${file_name}` : `From ${file_name}`;
  return page ? `From page ${page}` : "From the file";
}
