import { csvCell } from "./csv";

/**
 * D-510. One table a page hands out as a file, in either shape: CSV for a spreadsheet, Markdown for
 * reading or for another tool. A page builds the table from what it shows; this module only writes it,
 * so every Library tab's download reads the same way and none carries its own writer.
 */

export type TableValue = string | number | null | undefined;

export interface TableColumn<K extends string = string> {
  key: K;
  label: string;
  /** Answer-length text: in Markdown it is written as paragraphs under the row, not as a list line. */
  long?: boolean;
}

export interface ExportTable<K extends string = string> {
  /** The file's name without its extension, such as "tsi-library-facts-2026-11-12". */
  file: string;
  /** The Markdown file's heading, such as "Library facts". */
  title: string;
  /** One line under the heading: what the rows are and when they were read. */
  note: string;
  columns: readonly TableColumn<K>[];
  rows: ReadonlyArray<Record<K, TableValue>>;
  /** The column whose value heads each row's section in Markdown; the first column when not set. */
  heading?: K;
}

export const TABLE_FORMATS = ["csv", "md"] as const;
export type TableFormat = (typeof TABLE_FORMATS)[number];
export const isTableFormat = (v: unknown): v is TableFormat => typeof v === "string" && (TABLE_FORMATS as readonly string[]).includes(v);

const text = (v: TableValue): string => (v === null || v === undefined ? "" : String(v));

/** CSV with a byte order mark so Excel reads UTF-8 (curly quotes, accents), CRLF lines, and formula-safe cells. */
export function tableCsv(t: ExportTable): string {
  const lines = [t.columns.map((c) => csvCell(c.label)).join(",")];
  for (const row of t.rows) lines.push(t.columns.map((c) => csvCell(row[c.key])).join(","));
  return `﻿${lines.join("\r\n")}\r\n`;
}

/** A value on one Markdown line: line breaks folded, and characters that would start Markdown syntax made plain. */
function inline(v: TableValue): string {
  return text(v).replace(/\s*\r?\n\s*/g, " ").replace(/([\\`*_[\]<>#|])/g, "\\$1").trim();
}

/** Answer text kept as its own paragraphs, with a line that would read as a heading or a rule made plain. */
function block(v: TableValue): string {
  return text(v)
    .replace(/\r\n?/g, "\n")
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => p.replace(/^(#{1,6}\s|[-*_]{3,}\s*$|<)/gm, "\\$1"))
    .join("\n\n");
}

/** Markdown: the title, the note, then one section per row, its short values as a list and its long ones as paragraphs. */
export function tableMarkdown(t: ExportTable): string {
  const headingKey = t.heading ?? t.columns[0]?.key;
  const out = [`# ${inline(t.title)}`, "", inline(t.note)];
  for (const row of t.rows) {
    out.push("", `## ${inline(row[headingKey as string]) || "Untitled"}`, "");
    const short = t.columns.filter((c) => c.key !== headingKey && !c.long && text(row[c.key]) !== "");
    for (const c of short) out.push(`- ${inline(c.label)}: ${inline(row[c.key])}`);
    for (const c of t.columns.filter((c) => c.key !== headingKey && c.long && text(row[c.key]) !== "")) {
      out.push("", `**${inline(c.label)}**`, "", block(row[c.key]));
    }
  }
  return `${out.join("\n")}\n`;
}

/** The table as the file a person downloads: its bytes, its name and its type. */
export function tableFile(t: ExportTable, format: TableFormat): { buffer: Buffer; name: string; type: string } {
  return format === "csv"
    ? { buffer: Buffer.from(tableCsv(t), "utf8"), name: `${t.file}.csv`, type: "text/csv; charset=utf-8" }
    : { buffer: Buffer.from(tableMarkdown(t), "utf8"), name: `${t.file}.md`, type: "text/markdown; charset=utf-8" };
}
