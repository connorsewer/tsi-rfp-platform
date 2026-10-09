import { isOutsideCell, type Cell, type TableBlock } from "@/lib/ask/block-shape";
import { parseAnswer, type Inline } from "@/lib/ask/markdown";
import type { Source } from "@/lib/ask/sources";
import { plannedDay } from "@/lib/format/date";
import { label } from "@/lib/rfp/labels";
import type { Piece } from "./turn-view";

/**
 * R7, DESIGN.md Ask "Copy is what's on screen": what Copy puts on the clipboard, read from what the
 * turn drew and never read again. Pure, so the tests can hold it to oversight's conditions.
 */

/** A citation as words: the labels of the sources the check kept and the person may see. Pills that say "Not available to you" copy nothing. */
function citeWords(ids: readonly string[], cited: ReadonlySet<string>, sources: Record<string, Source>): string {
  const labels = ids.flatMap((id) => {
    const source = cited.has(id) ? sources[id] : undefined;
    return source && source.kind !== "missing" ? [source.label] : [];
  });
  return labels.length ? `(Source: ${[...new Set(labels)].join("; ")})` : "";
}

function plain(pieces: readonly Inline[], cited: ReadonlySet<string>, sources: Record<string, Source>): string {
  let out = "";
  for (const p of pieces) {
    if (p.t === "cite") {
      const words = citeWords(p.ids, cited, sources);
      if (words) out += `${out && !/\s$/.test(out) ? " " : ""}${words}`;
    } else out += "v" in p ? p.v : plain(p.c, cited, sources);
  }
  return out.replace(/[ \t]{2,}/g, " ").trim();
}

/** One text piece as plain paragraphs: a list keeps its bullets or numbers, code keeps its lines. */
function textOf(text: string, cited: ReadonlySet<string>, sources: Record<string, Source>): string {
  // Parsed as the panel draws it, every marker, then each checked against the ids the check kept.
  return parseAnswer(text, "all")
    .map((b) => {
      if (b.t === "pre") return b.v;
      if ("items" in b) return b.items.map((item, i) => `${b.t === "ul" ? "-" : `${i + 1}.`} ${plain(item, cited, sources)}`).join("\n");
      return plain(b.c, cited, sources);
    })
    .filter(Boolean)
    .join("\n\n");
}

/**
 * Copy the answer (oversight condition 2): the answer's words with each citation as its source's
 * label, a clarifying question as asked, a card as its sentence and a table as its one line. Never
 * the app's refusal line, an "Open" press, a download, the ending note or the work line: those
 * aren't the answer, and none of them is a piece here except the refusal and the press.
 */
export function answerText(shown: readonly Piece[], sources: Record<string, Source>): string {
  return shown
    .map((p) => {
      switch (p.kind) {
        case "text":
          return textOf(p.text, p.cited, sources);
        case "clarify":
          return p.q.asked;
        case "card":
          return p.says;
        case "block":
          return p.block.says;
        case "block-says":
          return p.says;
        default:
          return "";
      }
    })
    .map((s) => s.trim())
    .filter(Boolean)
    .join("\n\n");
}

/** A cell's words as the table draws them, on one line. */
function cellText(cell: Cell, type: TableBlock["columns"][number]["type"], zone: string): string {
  if (cell === null) return "";
  const words = isOutsideCell(cell) ? cell.text : typeof cell === "number" ? cell.toLocaleString("en-US") : type === "state" ? label(cell) : type === "date" ? plannedDay(cell, zone) : cell;
  return words.replace(/[\t\r\n]+/g, " ").trim();
}

/**
 * Copy on a table block (R7 §5): the rows drawn, never more, under the headers as drawn, tab
 * between cells and a line between rows, ready to paste into a sheet. The footer's quoted line,
 * where the buyer's words came from, goes last. Never every row, a total, or a file.
 */
export function tableTsv(block: TableBlock, zone: string): string {
  const line = (cells: string[]) => cells.join("\t");
  const rows = [
    line(block.columns.map((c) => c.label.replace(/[\t\r\n]+/g, " ").trim())),
    ...block.rows.map((row) => line(block.columns.map((c) => cellText(row.cells[c.key] ?? null, c.type, zone)))),
  ];
  if (block.quoted) rows.push(block.quoted.replace(/[\t\r\n]+/g, " ").trim());
  return rows.join("\n");
}
