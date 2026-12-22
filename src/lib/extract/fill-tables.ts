import { tablesOf, type TableGrid } from "@/lib/ingest/passages/tables";
import { tableMd } from "@/lib/text/rich";
import { shortId, type PassageRow } from "./passage-read";

/**
 * D-651: which of a file's tables the buyer wants filled in as one table (a KPI template, a list of
 * references). Such a table is one question, and the question's words are the whole table: its title,
 * its header, every row and every blank cell. Every other table stays as it was read, row by row: a
 * table that asks something in each row gets an answer for each row, and one that only informs is
 * whatever the two reads say of its rows.
 *
 * A blank cell alone says nothing, since most tables with one are not templates: the RFP also has to
 * ask for the table. When that is not clear the rows stay as they were read, so nothing leaves the list.
 */

export interface FillTable {
  /** Its passages in order, by short id: the title when nothing but the table sits under it, then every printed row. */
  ids: string[];
  /** The question's words: the title, then the table as stored lines (D-278). */
  words: string;
  /** Its title makes it one of the buyer's own documents ("Exhibit F Key Personnel"), which goes back as that document. */
  own_document: boolean;
}

/** What the two reads said of a passage, by short id. */
export interface ReadSoFar {
  /** Either read called it something the response must answer. */
  asks: (id: string) => boolean;
  /** Both reads did. */
  surelyAsks: (id: string) => boolean;
  parent: (id: string) => string | null;
}

/** A label is short and names something. Longer than this, a cell states or asks something of its own. */
const LABEL_WORDS = 10;
/** Words that make a cell a question or a duty, however short it is. */
const ASKS_ALONE = /\?|\b(?:shall|must|will)\b|^(?:describe|explain|provide|confirm|list|state|identify|indicate|attach|submit|detail|outline|demonstrate|discuss|does|do|is|are|can|has|have|how|what|who|when|where|why|which)\b/i;
/** What may stand before a cell's first word: its number or letter, and "Please". */
const OPENING = /^(?:\(?(?:question\s*|[a-z]+[.-]?)?\d+(?:\.\d+)*[a-z]?(?:[.):]+(?!\d)\s*|\s+)|\(?(?:[a-z]|[ivx]+)[.):]\s*)?(?:[-–—]\s*)?(?:please\s+)?/i;
/** A title that says the table itself is to be filled in, whatever its rows look like. */
const TEMPLATE = /\btemplate\b/i;
/** A title that asks for the table, unless its rows are questions of their own ("Technical Response Form"). */
const TO_COMPLETE = /\b(?:form|worksheet|to be completed|response table)\b/i;
/** Words above a table, or anywhere that names it, that ask the bidder for it. "May use the following table" does not; "use this template" does. */
const ASK = /\b(?:complete|completed|completing|fill (?:in|out)|filled (?:in|out)|provide|submit|enter|populate|respond|return)\b|\b(?:use|using|follow)\b.*\b(?:template|form|format)\b|(?:^|[.:]\s+)(?:please\s+)?list\b/i;
const THE_TABLE = /\b(?:table|template|form|chart|matrix|format|grid|below|following)\b/i;
/** How a title numbers its table ("Table 1-5"), which is how the rest of the RFP names it. */
const NUMBER = /^(?:table|form|exhibit|schedule|attachment|appendix|matrix|worksheet)\s+[A-Z]?[\d.\-–]*[A-Z\d]/i;

/** How a table is numbered and named elsewhere in the RFP, or null: "Form of Proposal" carries no number. */
export function tableNumber(title: string): string | null {
  const number = NUMBER.exec(title)?.[0];
  return number && /\s(?:[A-Z]|\S*\d\S*)$/.test(number) ? number : null;
}

/** Words that name the table with this number: not "Table 2-10" for "Table 2-1", and not "perform a" for "Form A". */
export const namesTable = (number: string) => new RegExp(`(?<![\\w-])${number.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+").replace(/[-–]/g, "[-–]")}(?![\\w–-]|\\.\\d)`, "i");

const DOCUMENT = /^(?:form|exhibit|schedule|attachment|appendix|worksheet)\b/i;

const wordsIn = (s: string) => s.split(/\s+/).filter(Boolean).length;
const isLabel = (cell: string) => wordsIn(cell) <= LABEL_WORDS && !ASKS_ALONE.test(cell.trim().replace(OPENING, ""));

/** Whether the table leaves places to fill, under column headings or beside row labels, and asks nothing row by row. */
export function hasPlacesToFill(t: Pick<TableGrid, "rows" | "header_rows" | "merges">): boolean {
  const columns = t.rows[0].length;
  if (columns < 2) return false;
  const covered = (row: number, col: number) => t.merges.some((m) => (m.row !== row || m.col !== col) && row >= m.row && row < m.row + m.down && col >= m.col && col < m.col + m.across);
  // A band over the whole width ("Customer service") groups the rows under it.
  const band = (row: number) => t.merges.some((m) => m.row === row && m.across === columns);
  const body = t.rows.map((cells, row) => ({ cells, row })).filter(({ row }) => row >= t.header_rows && !band(row));
  if (!body.length || (!t.header_rows && body.length < 2)) return false;
  if (!body.every(({ cells }) => cells.every((c) => !c || isLabel(c)))) return false;
  // Blank rows at the end are places for the bidder's own rows; one between filled rows is only space.
  const last = body[body.length - 1];
  if (t.header_rows && last.cells.every((c, col) => !c && !covered(last.row, col))) return true;
  const open = t.rows[0].map((_, col) => body.every(({ cells, row }) => !cells[col] && !covered(row, col)));
  // Row labels with nothing beside them; with no header, every column after the labels has to be open.
  return t.header_rows ? open.some(Boolean) && !open[0] : !open[0] && open.slice(1).every(Boolean) && body.every(({ cells }) => !!cells[0]);
}

/** The tables of one file the response fills in whole. */
export function fillTables(passages: readonly PassageRow[], read: ReadSoFar): FillTable[] {
  return tablesOf(passages).flatMap((t) => {
    if (!hasPlacesToFill(t)) return [];
    const ids = t.passages.map((k) => shortId(passages[k]));
    const above = before(passages, t.passages[0]);
    const title = t.caption !== null ? above[0] : undefined;
    if (!asked(passages, t, above, read)) return [];
    const own = new Set(title ? [shortId(title), ...ids] : ids);
    // A title that heads more than its table stays a heading, and the table still carries its words.
    const heads = title && passages.some((p) => !own.has(shortId(p)) && read.parent(shortId(p)) === shortId(title));
    return [{ ids: title && !heads ? [...own] : ids, words: fillWords(t), own_document: DOCUMENT.test(t.caption ?? "") }];
  });
}

/**
 * `starts` (passage to the passage its row starts with) with each table one row. A passage that carried on
 * a row now inside a table starts a row of its own, so no words are lost.
 */
export function startWhole(starts: ReadonlyMap<string, string>, tables: readonly FillTable[]): Map<string, string> {
  const tableOf = new Map(tables.flatMap((t) => t.ids.map((id) => [id, t.ids[0]] as const)));
  const left = new Map<string, string>();
  return new Map(
    [...starts].map(([id, start]) => {
      const table = tableOf.get(id);
      if (table || !tableOf.has(start)) return [id, table ?? start];
      if (!left.has(start)) left.set(start, id);
      return [id, left.get(start)!];
    }),
  );
}

/** The passages right above a table that are not page furniture, nearest first. */
function before(passages: readonly PassageRow[], first: number): PassageRow[] {
  const out: PassageRow[] = [];
  for (let k = first - 1; k >= 0 && out.length < 2; k--) {
    if (passages[k].style.table) break;
    if (passages[k].shape !== "furniture") out.push(passages[k]);
  }
  return out;
}

function asked(passages: readonly PassageRow[], t: TableGrid, above: PassageRow[], read: ReadSoFar): boolean {
  if (t.caption && TEMPLATE.test(t.caption)) return true;
  // Rows that are questions of their own to both reads each get their own answer.
  const questions = new Set(t.passages.filter((k) => passages[k].style.table!.row > t.header_rows && read.surelyAsks(shortId(passages[k]))).map((k) => passages[k].style.table!.row));
  if (questions.size > 1) return false;
  if (t.caption && TO_COMPLETE.test(t.caption)) return true;
  if (t.passages.some((k) => read.asks(shortId(passages[k]))) || (t.caption !== null && read.asks(shortId(above[0])))) return true;
  if (above.some((p) => ASK.test(p.text) && THE_TABLE.test(p.text))) return true;
  const number = t.caption && tableNumber(t.caption);
  if (!number) return false;
  const named = namesTable(number);
  return passages.some((p) => !p.style.table && p !== above[0] && named.test(p.text) && ASK.test(p.text));
}

/** The table with its title, as the question's words. */
function fillWords(t: TableGrid): string {
  const table = tableMd({ header: t.header_rows > 0, rows: t.rows, merges: t.merges });
  return t.caption ? `${t.caption}\n${table}` : table;
}
