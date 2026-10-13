import fs from "node:fs/promises";
import { readFileSync } from "node:fs";
import ExcelJS from "exceljs";
import mammoth from "mammoth";
import { checkZip, DOCX_LIMITS, XLSX_LIMITS } from "../zip-guard";
import { MAMMOTH_MAX_BYTES, readZipEntryText, stripHtml, topLevelBlocks, wordRunsToText } from "../text/docx";
import { cellText } from "../text/xlsx";
import { leadingLabel } from "./labels";
import { countChars, type LayoutReader, type Passage, type PassageRead, type PassageShape, type PassageSpan, type PassageStyle } from "./types";

/**
 * Passage readers for Word, Excel and text files (parsing step 1). These files already say where
 * their paragraphs, list items and rows are, so the cut follows the file; labels still come only
 * from the words typed in it.
 */

const clean = (s: string) => s.replace(/\s+/g, " ").trim();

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

// ------------------------------------------------------------------ Word

export const DOCX_READER = "docx-blocks@1";

/** Word, through mammoth's HTML like the page-text reader; `word/document.xml` when mammoth can't. */
export function docxReader(): LayoutReader {
  return {
    name: DOCX_READER,
    async read(filePath: string): Promise<PassageRead> {
      const buf = readFileSync(filePath);
      const sizes = checkZip(buf, DOCX_LIMITS, "This Word file");
      const fromXml = () => {
        const xml = readZipEntryText(buf, "word/document.xml");
        if (!xml) throw new Error("This Word file has no document part, so it can't be read.");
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
      let row = 0;
      for (const tr of topLevelBlocks(innerOf(block.inner), /^tr$/)) {
        row++;
        const cells = topLevelBlocks(innerOf(tr.inner), /^t[dh]$/).map((c) => clean(stripHtml(innerOf(c.inner))));
        if (!cells.some(Boolean)) continue;
        out.push(passage("table_row", cells.join("\t"), `table ${tableN} row ${row}`, { block: n, item: row }));
      }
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
    out.push(passage(level ? "heading" : "paragraph", text, `paragraph ${paragraphN}`, { block: n }, level ? { level: Number(level[1]) } : {}));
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
    if (own) out.push(passage("list_item", own, locator, { block, item: out.length + 1 }, { list: { ordered, level, index: i + 1 }, ...(ordered ? {} : { bullet: true }) }));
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
      let row = 0;
      for (const tr of topLevelBlocks(innerOf(block.inner), /^w:tr$/)) {
        row++;
        const cells = topLevelBlocks(innerOf(tr.inner), /^w:tc$/).map((c) => clean(wordRunsToText(c.inner)));
        if (!cells.some(Boolean)) continue;
        out.push(passage("table_row", cells.join("\t"), `table ${tableN} row ${row}`, { block: n, item: row }));
      }
      return;
    }
    paragraphN++;
    const text = clean(wordRunsToText(block.inner));
    if (text) out.push(passage("paragraph", text, `paragraph ${paragraphN}`, { block: n }));
  });
  return read(out, countChars(wordRunsToText(body)), DOCX_READER);
}

// ------------------------------------------------------------------ Excel

export const XLSX_READER = "xlsx-rows@1";

/** One passage per row with text, cells in column order with a tab between; formulas as their text, never evaluated. */
export function xlsxReader(): LayoutReader {
  return {
    name: XLSX_READER,
    async read(filePath: string): Promise<PassageRead> {
      checkZip(filePath, XLSX_LIMITS, "This spreadsheet");
      const workbook = new ExcelJS.Workbook();
      await workbook.xlsx.readFile(filePath);
      const out: Passage[] = [];
      let source = 0;
      workbook.eachSheet((sheet) => {
        const hidden = sheet.state !== "visible";
        sheet.eachRow((row, rowNumber) => {
          const cells: { col: number; text: string }[] = [];
          row.eachCell({ includeEmpty: false }, (cell, col) => {
            // A merged range's other cells repeat its first cell's value; the words are in the first one only.
            if (cell.isMerged && cell.master !== cell) return;
            const text = cellText(cell);
            source += countChars(text);
            if (text.trim()) cells.push({ col, text: clean(text) });
          });
          if (!cells.length) return;
          const text = cells.map((c) => c.text).join("\t");
          const p = passage("table_row", text, `${sheet.name} row ${rowNumber}`, { sheet: sheet.name, row: rowNumber, cols: cells.map((c) => c.col) }, hidden ? { hidden } : {});
          // An item number alone in the first cell ("Q12", "1.1.1") is the row's label.
          if (!p.label && cells.length > 1 && ID_CELL.test(cells[0].text)) {
            p.label = cells[0].text.replace(/[.)]$/, "");
            p.body_start = cells[0].text.length + 1;
          }
          out.push(p);
        });
      });
      return read(out, source, XLSX_READER);
    },
  };
}

const ID_CELL = /^([A-Za-z]{1,4}[-.]?)?\d{1,3}(\.\d{1,3}){0,5}[a-z]?[.)]?$/;

// ------------------------------------------------------------------ text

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

// ------------------------------------------------------------- page text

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
