import fs from "node:fs/promises";
import { readFileSync } from "node:fs";
import mammoth from "mammoth";
import { checkZip, DOCX_LIMITS } from "../zip-guard";
import { MAMMOTH_MAX_BYTES, readZipEntryText, stripHtml, topLevelBlocks, wordRunsToText } from "../text/docx";
import { columnLetter, leftOutNote, openWorkbook, shownCells } from "../text/workbook";
import { sheetForm, type FormPair } from "../text/xlsx-form";
import { leadingLabel } from "./labels";
import { placeOf, type PlacedCell } from "./tables";
import { countChars, type LayoutReader, type Passage, type PassageChoices, type PassageRead, type PassageShape, type PassageSpan, type PassageStyle } from "./types";

/**
 * Passage readers for Word, Excel and text files. These files already say where
 * their paragraphs, list items and rows are, so the cut follows the file; labels still come only
 * from the words typed in it.
 */

const clean = (s: string) => s.replace(/\s+/g, " ").trim();

/**
 * D-427: a bold run-in title at the start of a Word paragraph ("<strong>Service Availability:</strong> Is there…"),
 * as the PDF reader keeps one (`pdf-layout.ts`). Only when words that are not bold follow it.
 */
export function htmlLead(inner: string): string | undefined {
  // A block's html keeps its own open tag ("<p>", "<li>").
  // Bold comes as <strong>, or <b> from some style maps.
  const m = /^\s*(?:<(?:p|li)\b[^>]*>\s*)?((?:<(strong|b)>[\s\S]*?<\/\2>\s*)+)/.exec(inner);
  if (!m) return undefined;
  const lead = clean(stripHtml(m[1]));
  const rest = clean(stripHtml(inner.slice(m[0].length)));
  return lead && rest ? lead.slice(0, 200) : undefined;
}

/** The same for `word/document.xml`: the paragraph's first runs, while each is bold (`<w:b/>`, not `w:val="0"`). */
export function xmlLead(paragraph: string): string | undefined {
  const runs = topLevelBlocks(paragraph, /^w:r$/);
  const lead: string[] = [];
  let i = 0;
  for (; i < runs.length; i++) {
    // A run's properties come first in it; reading only its start keeps a hostile run from taking long.
    const props = /^\s*<w:r\b[^>]*>\s*(<w:rPr\b[\s\S]{0,2000}?<\/w:rPr>)/.exec(runs[i].inner.slice(0, 4000))?.[1] ?? "";
    const bold = /<w:b(?:\s[^>]*)?\/>/.exec(props);
    if (!bold || /w:val="(?:0|false)"/.test(bold[0])) break;
    lead.push(wordRunsToText(runs[i].inner));
    if (lead.join("").length > 200) return undefined;
  }
  const title = clean(lead.join(""));
  const rest = clean(runs.slice(i).map((r) => wordRunsToText(r.inner)).join(""));
  return title && rest ? title.slice(0, 200) : undefined;
}

function passage(shape: PassageShape, text: string, locator: string, anchor: PassageSpan, style: PassageStyle = {}): Passage {
  let label: string | null = null;
  let body_start = 0;
  const found = shape === "furniture" ? null : leadingLabel(text);
  const cell = shape === "table_row" ? /^(\d{1,3})\t/.exec(text) : null;
  if (found) {
    label = found.label;
    body_start = found.end;
    if (found.bullet) style = { ...style, bullet: true };
  } else if (cell) {
    label = cell[1];
    body_start = cell[0].length;
  }
  // A paragraph that opens with a typed number or bullet is a list item.
  const kind = shape === "paragraph" && found ? "list_item" : shape;
  return { shape: kind, text, label, body_start, page: null, page_end: null, locator, anchor: [anchor], style, chars: countChars(text) };
}

/** @2 (D-651): each table row says which table it is in, its row and columns, and the table's size. Its words and ids are as in @1 (`idReaderOf`). */
export const DOCX_READER = "docx-blocks@2";

/** A Word table's row as the file has it: `down` counts the rows a merged cell covers, 0 for a cell that carries on the one above. */
interface WordRow {
  header: boolean;
  cells: { text: string; across: number; down: number }[];
}

/** One passage per row with words. A blank row makes none, but it is counted, so the table can be put back whole (`tablesOf`). */
function tableRows(rows: WordRow[], n: number, block: number): Passage[] {
  // The columns a merged cell above still covers, and the last row it covers.
  const taken = new Map<number, number>();
  let columns = 1;
  const placed = rows.map((r, k) => {
    let col = 1;
    return r.cells.map((c): PlacedCell => {
      // A cell that carries on the one above stands in the place it covers.
      if (c.down > 0) while ((taken.get(col) ?? 0) > k) col++;
      const place = { col, across: c.across, down: Math.max(c.down, 1) };
      if (c.down > 1) for (let i = 0; i < c.across; i++) taken.set(col + i, k + c.down);
      col += c.across;
      columns = Math.max(columns, col - 1);
      return place;
    });
  });
  const out: Passage[] = [];
  rows.forEach((r, k) => {
    if (!r.cells.some((c) => c.text)) return;
    // What carries on from above is no merged cell of its own.
    const cells = placed[k].map((c, i) => (r.cells[i].down ? c : { ...c, across: 1 }));
    const table = { ...placeOf(n, k + 1, cells), ...(out.length ? {} : { size: { rows: rows.length, columns } }), ...(r.header ? { header: true as const } : {}) };
    out.push(passage("table_row", r.cells.map((c) => c.text).join("\t"), `table ${n} row ${k + 1}`, { block, item: k + 1 }, { table }));
  });
  return out;
}

const spanOf = (open: string, name: string) => Math.min(Math.max(Number(new RegExp(`\\b${name}="(\\d+)"`).exec(open)?.[1] ?? 1) || 1, 1), 200);

/** A row of mammoth's table: rowspan and colspan as in any web page, and a header row's cells as `<th>`. */
function htmlRow(tr: string): WordRow {
  const cells = topLevelBlocks(innerOf(tr), /^t[dh]$/);
  return {
    header: cells.length > 0 && cells.every((c) => c.tag === "th"),
    cells: cells.map((c) => {
      const open = /^<[^>]*>/.exec(c.inner)?.[0] ?? "";
      return { text: clean(stripHtml(innerOf(c.inner))), across: spanOf(open, "colspan"), down: spanOf(open, "rowspan") };
    }),
  };
}

/** The rows of a `<w:tbl>`: a cell's `gridSpan` is its columns, and `vMerge` with no "restart" carries on the cell above. */
function xmlRows(tbl: string): WordRow[] {
  const above = new Map<number, { down: number }>();
  return topLevelBlocks(innerOf(tbl), /^w:tr$/).map((tr) => {
    const row = innerOf(tr.inner);
    let col = 1;
    const cells = topLevelBlocks(row, /^w:tc$/).map((c) => {
      const props = /<w:tcPr\b[\s\S]{0,4000}?<\/w:tcPr>/.exec(c.inner.slice(0, 5000))?.[0] ?? "";
      const merge = /<w:vMerge\b[^>]*>/.exec(props)?.[0];
      const on = merge && !/"restart"/.test(merge) ? above.get(col) : undefined;
      if (on) on.down++;
      const cell = { text: clean(wordRunsToText(c.inner)), across: spanOf(/<w:gridSpan\b[^>]*>/.exec(props)?.[0] ?? "", "w:val"), down: on ? 0 : 1 };
      if (merge && !on) above.set(col, cell);
      else if (!merge) above.delete(col);
      col += cell.across;
      return cell;
    });
    const mark = /<w:tblHeader\b[^>]*>/.exec(/<w:trPr\b[\s\S]{0,4000}?<\/w:trPr>/.exec(row.slice(0, 5000))?.[0] ?? "")?.[0];
    return { header: !!mark && !/w:val="(?:0|false)"/.test(mark), cells };
  });
}

/** Word, through mammoth's HTML like the page-text reader; `word/document.xml` when mammoth can't. */
export function docxReader(): LayoutReader {
  return {
    name: DOCX_READER,
    async read(filePath: string): Promise<PassageRead> {
      const buf = readFileSync(filePath);
      const sizes = checkZip(buf, DOCX_LIMITS, "This Word file");
      const fromXml = () => {
        const xml = readZipEntryText(buf, "word/document.xml");
        if (!xml) throw new Error("This Word file has no document part, so it cannot be read.");
        return docxXmlPassages(xml);
      };
      if ((sizes.get("word/document.xml") ?? 0) > MAMMOTH_MAX_BYTES) return fromXml();
      let html: string;
      try {
        html = (
          await mammoth.convertToHtml({ path: filePath }, { externalFileAccess: false, convertImage: mammoth.images.imgElement(() => Promise.resolve({ src: "" })) })
        ).value;
      } catch {
        return fromXml();
      }
      return docxHtmlPassages(html);
    },
  };
}

const read = (passages: Passage[], source_chars: number, reader: string): PassageRead => ({
  reader,
  passages,
  source_chars,
  page_count: null,
  pages_read: null,
  pages_without_text: 0,
  capped: false,
});

/** Passages from mammoth's HTML: headings, paragraphs, each list item, each table row. */
export function docxHtmlPassages(html: string): PassageRead {
  const out: Passage[] = [];
  let paragraphN = 0;
  let tableN = 0;
  topLevelBlocks(html, /^(p|h[1-6]|ul|ol|table)$/).forEach((block, k) => {
    const n = k + 1;
    if (block.tag === "table") {
      tableN++;
      out.push(...tableRows(topLevelBlocks(innerOf(block.inner), /^tr$/).map((tr) => htmlRow(tr.inner)), tableN, n));
      return;
    }
    paragraphN++;
    if (block.tag === "ul" || block.tag === "ol") {
      const items: Passage[] = [];
      listItems(block.inner, 0, `paragraph ${paragraphN}`, n, items);
      out.push(...items);
      return;
    }
    const text = clean(stripHtml(block.inner));
    if (!text) return;
    const level = /^h([1-6])$/.exec(block.tag);
    const lead = level ? undefined : htmlLead(block.inner);
    out.push(passage(level ? "heading" : "paragraph", text, `paragraph ${paragraphN}`, { block: n }, level ? { level: Number(level[1]) } : lead ? { lead } : {}));
  });
  return read(out, countChars(stripHtml(html)), DOCX_READER);
}

/** The element's content between its own opening and closing tags. */
function innerOf(el: string): string {
  return el.replace(/^<[^>]+>/, "").replace(/<\/[^>]+>\s*$/, "");
}

/**
 * One passage per list item, nested lists after their parent. Word's automatic numbers aren't in
 * the text: mammoth gives only an item's place in its own list, which isn't the number the buyer
 * printed ("4.3.2", a list that carries on after a paragraph), so it's kept as position, never as a label.
 */
function listItems(listHtml: string, level: number, locator: string, block: number, out: Passage[]) {
  const ordered = /^<ol\b/i.test(listHtml);
  topLevelBlocks(innerOf(listHtml), /^li$/).forEach((li, i) => {
    const body = innerOf(li.inner);
    const nested = topLevelBlocks(body, /^(ul|ol)$/);
    const own = clean(stripHtml(nested.reduce((rest, x) => rest.replace(x.inner, " "), body)));
    const lead = own ? htmlLead(nested.reduce((rest, x) => rest.replace(x.inner, " "), body)) : undefined;
    if (own) out.push(passage("list_item", own, locator, { block, item: out.length + 1 }, { list: { ordered, level, index: i + 1 }, ...(ordered ? {} : { bullet: true }), ...(lead ? { lead } : {}) }));
    for (const x of nested) listItems(x.inner, level + 1, locator, block, out);
  });
}

/** Passages straight from `word/document.xml`, for a file too big for mammoth. */
export function docxXmlPassages(xml: string): PassageRead {
  const body = /<w:body\b[^>]*>([\s\S]*)<\/w:body>/.exec(xml)?.[1] ?? xml;
  const out: Passage[] = [];
  let paragraphN = 0;
  let tableN = 0;
  topLevelBlocks(body, /^w:(p|tbl)$/).forEach((block, k) => {
    const n = k + 1;
    if (block.tag === "w:tbl") {
      tableN++;
      out.push(...tableRows(xmlRows(block.inner), tableN, n));
      return;
    }
    paragraphN++;
    const text = clean(wordRunsToText(block.inner));
    const lead = text ? xmlLead(block.inner) : undefined;
    if (text) out.push(passage("paragraph", text, `paragraph ${paragraphN}`, { block: n }, lead ? { lead } : {}));
  });
  return read(out, countChars(wordRunsToText(body)), DOCX_READER);
}

/**
 * @2 (D-461): only what Excel shows, with each row's dropdown choices. @3 (D-592): a form row with labels side by
 * side is one passage per label. Ids still hash "xlsx-rows@1" (`idReaderOf`), so a row whose words did not change keeps its id.
 */
export const XLSX_READER = "xlsx-rows@3";

/**
 * One passage per row with words, as the bidder sees the workbook in Excel: hidden sheets, rows and
 * columns are left out and named in the read's note. Cells in column order with a tab between;
 * formulas as their text, never evaluated. A row's dropdowns ride on the passage as its choices.
 * D-592: a row of a form table with two or more labels side by side (`sheetForm`) is one passage per
 * label and the cell beside it, so each label is its own question.
 */
export function xlsxReader(): LayoutReader {
  return {
    name: XLSX_READER,
    async read(filePath: string): Promise<PassageRead> {
      const wb = await openWorkbook(filePath);
      const out: Passage[] = [];
      let source = 0;
      for (const sheet of wb.sheets) {
        const maxCol = sheet.columnCount;
        const form = sideBySide(sheetForm(sheet));
        sheet.eachRow((row, rowNumber) => {
          const cells = shownCells(sheet, row).map((c) => ({ col: c.col, raw: c.text, text: clean(c.text) }));
          if (!cells.length) return;
          for (const c of cells) source += countChars(c.raw);
          const choices: PassageChoices[] = [];
          for (let col = 1; col <= maxCol; col++) {
            if (sheet.getColumn(col).hidden) continue;
            const options = wb.choices(sheet, rowNumber, col);
            if (options) choices.push({ column: columnLetter(col), options });
          }
          const pairs = form.get(rowNumber);
          if (pairs) {
            for (const pair of pairs) {
              const own = cells.filter((c) => c.col === pair.label_col || c.col === pair.value_col);
              const picks = choices.filter((c) => c.column === columnLetter(pair.value_col));
              const where = `${sheet.name} row ${rowNumber}, columns ${columnLetter(pair.label_col)} and ${columnLetter(pair.value_col)}`;
              out.push(passage("table_row", own.map((c) => c.text).join("\t"), where, { sheet: sheet.name, row: rowNumber, cols: own.map((c) => c.col) }, picks.length ? { choices: picks } : {}));
            }
            return;
          }
          const text = cells.map((c) => c.text).join("\t");
          const p = passage("table_row", text, `${sheet.name} row ${rowNumber}`, { sheet: sheet.name, row: rowNumber, cols: cells.map((c) => c.col) }, choices.length ? { choices } : {});
          // An item number alone in the first cell ("Q12", "1.1.1") is the row's label.
          if (!p.label && cells.length > 1 && ID_CELL.test(cells[0].text)) {
            p.label = cells[0].text.replace(/[.)]$/, "");
            p.body_start = cells[0].text.length + 1;
          }
          out.push(p);
        });
      }
      return { ...read(out, source, XLSX_READER), left_out: leftOutNote(wb.left_out) };
    },
  };
}

/** The form rows with two or more labels side by side, by row: a row with one label is one question as it stands. */
function sideBySide(pairs: FormPair[]): Map<number, FormPair[]> {
  const byRow = new Map<number, FormPair[]>();
  for (const p of pairs) byRow.set(p.row, [...(byRow.get(p.row) ?? []), p]);
  for (const [row, ps] of byRow) if (ps.length < 2) byRow.delete(row);
  return byRow;
}

const ID_CELL = /^([A-Za-z]{1,4}[-.]?)?\d{1,3}(\.\d{1,3}){0,5}[a-z]?[.)]?$/;

export const TEXT_READER = "text-lines@1";

/** Paragraphs split at blank lines; a line that opens with a number or bullet starts an item. */
export function textReader(): LayoutReader {
  return {
    name: TEXT_READER,
    async read(filePath: string): Promise<PassageRead> {
      const raw = (await fs.readFile(filePath, "utf8")).replace(/^﻿/, "").replace(/\r\n?/g, "\n");
      return textPassages(raw);
    },
  };
}

export function textPassages(raw: string): PassageRead {
  const out: Passage[] = [];
  let cur: { first: number; lines: string[] } | null = null;
  const flush = () => {
    if (cur) out.push(passage("paragraph", clean(cur.lines.join(" ")), `line ${cur.first}`, { line: cur.first }));
    cur = null;
  };
  raw.split("\n").forEach((line, k) => {
    if (!line.trim()) return flush();
    if (cur && leadingLabel(line.trim())) flush();
    if (!cur) cur = { first: k + 1, lines: [] };
    cur.lines.push(line);
  });
  flush();
  return read(out, countChars(raw), TEXT_READER);
}

export const PAGE_TEXT_READER = "page-text-lines@1";

/**
 * The passages of a file no layout reader could take, cut from the page text extraction already
 * stored for it (`document_chunks`): each chunk split like a text file, keeping the chunk's
 * locator. Structure is only what the text's own numbers and blank lines show.
 */
export function pageTextPassages(chunks: Array<{ locator_value: string; text: string }>): PassageRead {
  const out: Passage[] = [];
  let source = 0;
  for (const c of chunks) {
    source += countChars(c.text);
    const page = /^page (\d+)$/i.exec(c.locator_value);
    for (const p of textPassages(c.text).passages) {
      const n = page ? Number(page[1]) : null;
      out.push({ ...p, locator: c.locator_value, page: n, page_end: n });
    }
  }
  return read(out, source, PAGE_TEXT_READER);
}
