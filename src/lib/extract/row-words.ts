import { tablesOf, type TableMerge } from "@/lib/ingest/passages/tables";
import type { PassageSpan, PassageStyle } from "@/lib/ingest/passages/types";
import { tableMd } from "@/lib/text/rich";

/**
 * D-407. A requirement row's words from its passages. Most rows read as one run of words, the
 * passages joined by a space, as they always have. A buyer's table inside a row is kept as D-278's
 * table lines, so the row, the drafter and the answer see a table:
 *
 * - two or more table rows in a row of the list (a statistics table under its lead-in), cells as the file has them;
 * - a fill-in table the file lost the lines of: a question ending in "?", then two or more short labels
 *   that each end in ":" and nothing else ("…for the services? New Accounts: Existing Accounts (to be
 *   transferred): Garnishing: Other:"), one row per label with its value cell left empty. Words ending
 *   in "." before the labels ("Address the following. Technical Approach: Staffing:") are a list of
 *   topics to write about, not cells to fill, and stay words.
 *
 * A passage the file starts with its own number or bullet ("(ii) FAR 52.203-17, ...") starts a new line with
 * its number kept, as Join lays out rows (D-350), so a writer can point to the item by its number (D-571).
 *
 * A workbook's rows stay words: a spreadsheet is a table already, and its answer goes in its cells.
 * Word's second-level bullet, a lone "o" in Courier New, comes through a PDF as a letter; one at either
 * end of the row (after a question or a label at the end) is the list's mark, not the buyer's words, and goes.
 */

export type RowPassage = { text: string; body_start: number; shape?: string; anchor?: PassageSpan[]; style?: PassageStyle };

const inSheet = (p: RowPassage) => (p.anchor ?? []).some((a) => "sheet" in a);
const isTableRow = (p: RowPassage) => p.shape === "table_row" && !inSheet(p) && p.text.includes("\t");

/** The cells of a run of table rows. A file that gives each row's place in its table (D-651) keeps every cell under its own column. */
function cellsOf(run: { p: RowPassage; text: string }[]): { rows: string[][]; merges?: TableMerge[] } {
  const places = run.map((x) => x.p.style?.table);
  if (!places.every((t) => t && t.n === places[0]!.n && !t.repeat)) return { rows: run.map((x) => x.text.split("\t").map((c) => c.trim())) };
  const [grid] = tablesOf(run.map(({ p }) => ({ text: p.text, shape: "table_row" as const, style: p.style! })));
  const first = Math.min(...places.map((t) => t!.row)) - 1;
  const last = Math.max(...places.map((t) => t!.row));
  return { rows: grid.rows.slice(first, last), merges: grid.merges.map((m) => ({ ...m, row: m.row - first, down: Math.min(m.down, last - m.row) })).filter((m) => m.across > 1 || m.down > 1) };
}

/** A lone "o" bullet at the start (before a capital) or the end (after ":", "?" or "."; "Exhibit o" stays). */
export function withoutStrayBullets(text: string): string {
  return text.replace(/^o\s+(?=[A-Z(“"])/, "").replace(/(?<=[:?.])\s+o$/, "").trim();
}

/** A label a fill-in table prints in its first column: one to eight words, no sentence inside it. */
const LABEL = /^[A-Z0-9(][^.?!;:\t]{0,79}$/;
/** A label that introduces what follows ("Reports include:", "as follows:") is the buyer's sentence, not a cell. */
const LEADS_ON = /\b(?:include|includes|including|following|follows|below|for|of|to|as|are|is)$/i;

/**
 * The fill-in table at the end of a run of words, if there is one: the question before it (ending in
 * "?") and its labels, each keeping its ":". Null when the words don't end that way.
 */
export function fillInLabels(text: string): { lead: string; labels: string[] } | null {
  const m = /^([\s\S]*\?)\s+([^.?!;\t]+:)$/.exec(text.trim());
  if (!m) return null;
  const labels = m[2]
    .split(/(?<=:)\s+/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (labels.length < 2) return null;
  if (!labels.every((l) => l.endsWith(":") && LABEL.test(l.slice(0, -1).trim()) && !LEADS_ON.test(l.slice(0, -1).trim()) && l.split(/\s+/).length <= 8)) return null;
  return { lead: m[1].trim(), labels };
}

/** A run of words, with a fill-in table at its end set out as one. */
function wordsWithFillIn(words: string): string {
  const fill = fillInLabels(words);
  return fill ? `${fill.lead}\n${tableMd({ header: false, rows: fill.labels.map((l) => [l, ""]) })}` : words;
}

/** A row's words: the first passage after the buyer's number (the Label column shows it), then the passages that carry it on. */
export function rowWords(ps: RowPassage[]): string {
  const parts = ps.map((p, i) => ({ p, text: (i === 0 ? p.text.slice(p.body_start) : p.text).trim() })).filter((x) => x.text);
  const out: string[] = [];
  let words: string[] = [];
  const flush = () => {
    // Stray bullets come off the run as a whole, as `sameKey` takes them off, so a row read before still matches.
    const w = withoutStrayBullets(words.join(" ").replace(/\n /g, "\n"));
    if (w) out.push(w);
    words = [];
  };
  for (let i = 0; i < parts.length; i++) {
    let j = i;
    while (j < parts.length && isTableRow(parts[j].p)) j++;
    if (j - i >= 2) {
      flush();
      out.push(tableMd({ header: false, ...cellsOf(parts.slice(i, j)) }));
      i = j - 1;
      continue;
    }
    if (parts[i].text === "o") continue;
    // D-571: a passage with its own number or bullet starts its own line, in the same run of words, so a
    // fill-in table's labels still follow their question.
    if (words.length && parts[i].p.body_start > 0) words[words.length - 1] += "\n";
    words.push(parts[i].text);
  }
  flush();
  // A run of words that is the row's last part may end in a fill-in table.
  if (out.length && !out[out.length - 1].startsWith("|")) out[out.length - 1] = wordsWithFillIn(out[out.length - 1]);
  return out.join("\n");
}
