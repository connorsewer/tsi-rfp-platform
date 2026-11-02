/**
 * D-337b2. The writer's view of the files an expert emailed, and the words "Put these lines in the box"
 * writes. Kept apart from writer-files.ts so the page's script can use it without the server code.
 */

export interface WriterFile {
  id: string;
  name: string;
  status: "reading" | "read" | "failed" | "kept" | "removed";
  /** The sentence for a failed reading, with the next act. */
  failure: string | null;
  added_by: string;
}

export interface WriterFiles {
  gate: boolean;
  /** The expert's first and full name, for the page's words. */
  expert: { first: string; name: string };
  files: WriterFile[];
  /** Across the files: reading while any is, else read (kept on a gate). */
  status: "none" | "reading" | "read" | "failed" | "kept";
  /** The lines Signet found in the files for this question, each naming its file. */
  lines: Array<{ text: string; page: number | null; file_name: string }>;
  full: boolean;
}

const nameList = (names: readonly string[]) => (names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`);

/**
 * What "Put these lines in the box" puts in the record box: each line as a quote with where it is,
 * then the files it came from and who sent them. Never Signet's answer; the writer edits it, and
 * nothing is recorded until they press Record answer.
 */
export function linesForBox(v: Pick<WriterFiles, "lines" | "files" | "expert">): string {
  if (!v.lines.length) return "";
  const quotes = v.lines.map((l) => `“${l.text}” (${[l.page != null ? `page ${l.page}` : null, l.file_name].filter(Boolean).join(", ")})`);
  const names = [...new Set(v.lines.map((l) => l.file_name))];
  return [...quotes, `From the ${names.length > 1 ? "files" : "file"} ${nameList(names)} that ${v.expert.name} sent by email.`].join("\n\n");
}
