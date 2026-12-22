import { questionWords } from "@/lib/write/checkbox-options";
import fs from "node:fs";
import path from "node:path";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { formatDocx } from "./format/apply";
import { documentFormat } from "@/lib/response/format";
import { AlignmentType, BorderStyle, CommentRangeEnd, CommentRangeStart, CommentReference, Document, Footer, HeadingLevel, ImageRun, Packer, PageNumber, Paragraph, ShadingType, Table, TableCell, TableRow, TextRun, VerticalAlign, VerticalMergeType, WidthType, type ICommentOptions, type ParagraphChild } from "docx";
import type { Db } from "@/lib/domain/db";
import { latestResponses } from "@/lib/domain/latest-version";
import { content_items, requirements, rfp_opportunities } from "@/lib/domain/schema";
import { headingOf, headingStyle, paragraphStyle, paragraphStyleOf, PARAGRAPH_STYLES, parseInline, plainText, tableAt, type Span, type TableBlock } from "@/lib/text/rich";
import { CHARACTER_STYLES, characterStyle, wordName } from "./styles/offered";
import { rowSlots } from "@/lib/text/table-spans";
import { STYLE_CATALOG } from "./styles/catalog.generated";
import { END, START, formatTag, textForMode, wrapControls, type TagMode } from "./word-tags";
import { labelFixer, printedLabels } from "@/lib/rfp/source-label";
import { printable } from "@/lib/text/printable";
import { destinations, fillsSheet } from "@/lib/extract/destinations";
import { leadIns, leadInToWrite } from "@/lib/write/lead-in";
import { headingLevels, headingPaths, headingsToWrite, printedHeading, inDocumentOrder, isHeading, levelOf, questionLevel } from "@/lib/extract/outline";
import { AI_UNTOUCHED_LINE, untouchedAi } from "@/lib/draft/authorship";
import { findQuote } from "@/lib/comments/anchor";
import { initialsOf, threadsForWord } from "@/lib/comments/word";
import { APP_AUTHOR } from "./word-extras";
import { figureOf } from "@/lib/exhibits/figures";
import { figureAlt, figureFiles, shownSize, type FigureFile } from "@/lib/exhibits/figure-files";
import { teamDay } from "@/lib/time/days";
import { isApprovedStatus } from "@/lib/review/approved";
import { rowNamer } from "@/lib/extract/row-name";

/**
 * Branded Word documents whose answers can come back. Brand tokens and the logo rule come
 * from the TSI Marketing workspace's docx helper: set one dimension on a
 * brand asset and let the other compute, or the logo ships stretched.
 */
export const DARK = "001E41", BRIGHT = "4396F6", GREY = "5A6472", INK = "1B2430", RULE = "D6DCE5";

/**
 * D-653: the working copy's definitions of the marked answer styles (Lead, Eyebrow, KPI and the rest):
 * the Style Template's name, size, colour, weight and spacing, in the working copy's own font.
 */
function markedStyles() {
  return PARAGRAPH_STYLES.filter((p) => p.mark.startsWith("[[")).map((p) => {
    const d = STYLE_CATALOG.find((s) => s.id === p.word)!;
    return {
      id: p.word,
      name: p.wordName,
      next: "Normal",
      quickFormat: true,
      run: { font: FONT, size: d.run.size, color: d.run.color, bold: d.run.bold, allCaps: d.run.caps, smallCaps: d.run.smallCaps, characterSpacing: d.run.tracking },
      paragraph: { spacing: { before: d.paragraph.before, after: d.paragraph.after, line: d.paragraph.line } },
    };
  });
}
const FONT = "Calibri";

/** D-653: a word style prints as the run's Word style, with no colour of the run's own to hide the style's. */
const inStyle = (s: Span) => (s.run ? { style: characterStyle(s.run)!.word, color: undefined } : {});

/** D-653: the working copy's word styles (Dark Blue, Light Blue): the Style Template's names, colours and base style. */
function characterStyles() {
  return CHARACTER_STYLES.map((c) => {
    const d = STYLE_CATALOG.find((s) => s.id === c.word)!;
    const basedOn = CHARACTER_STYLES.some((o) => o.word === d.basedOn) ? d.basedOn : undefined;
    return { id: c.word, name: wordName(c), ...(basedOn ? { basedOn } : {}), run: { color: d.run.color, bold: d.run.bold, italics: d.run.italic } };
  });
}
/** What a document's body holds: paragraphs, and an answer's tables (D-278). */
export type BodyPart = Paragraph | Table;
const PAGE_W = 12240, PAGE_H = 15840, MARGIN = 1080;

/** Intrinsic pixels from the PNG IHDR, so the second dimension is derived and never guessed. */
function pngSize(file: string): { w: number; h: number } {
  const head = fs.readFileSync(file).subarray(16, 24);
  return { w: head.readUInt32BE(0), h: head.readUInt32BE(4) };
}

/** Width is set; height follows the real aspect ratio. */
function logoRun(file: string, width: number): ImageRun {
  const { w, h } = pngSize(file);
  return new ImageRun({ type: "png", data: fs.readFileSync(file), transformation: { width, height: width * (h / w) } });
}

/**
 * Word refuses a whole file over one character XML can't hold, and the docx package writes them
 * as given. A vertical tab (Word's own line break, pasted from Word or Excel) becomes a new line;
 * other control characters are dropped and a broken emoji half becomes �. Whole emoji are kept (D-052).
 */
export function xmlSafe(t: string): string {
  return t
    .replace(/[\v\f]/g, "\n")
    .replace(/[\u0000-\u0008\u000E-\u001F\u007F\uFFFE\uFFFF]/g, "")
    .toWellFormed();
}

export const text = (t: string, o: { size?: number; color?: string; bold?: boolean; italics?: boolean } = {}) =>
  new TextRun({ text: xmlSafe(t), font: FONT, size: o.size ?? 21, color: o.color ?? INK, bold: o.bold, italics: o.italics });

export const para = (t: string, o: Parameters<typeof text>[1] & { after?: number; before?: number } = {}) =>
  new Paragraph({ spacing: { before: o.before ?? 0, after: o.after ?? 120 }, children: [text(t, o)] });

const WORD_LEVELS = [HeadingLevel.HEADING_1, HeadingLevel.HEADING_2, HeadingLevel.HEADING_3, HeadingLevel.HEADING_4, HeadingLevel.HEADING_5, HeadingLevel.HEADING_6] as const;
const wordLevel = (level: number) => WORD_LEVELS[Math.min(Math.max(level, 1), WORD_LEVELS.length) - 1];

/**
 * A question's line. It always looks the same; its Word style is one level under the RFP
 * heading it sits under (D-174), Heading 2 when there is none, so the navigation pane and a
 * table of contents nest it there.
 */
export const heading = (t: string, level = 2, comments: readonly number[] = []) =>
  new Paragraph({
    heading: wordLevel(level),
    spacing: { before: 360, after: 120 },
    children: [...comments.map((c) => new CommentRangeStart(c)), text(t, { size: 24, bold: true, color: DARK }), ...comments.flatMap(commentEnd)],
  });

const commentEnd = (c: number) => [new CommentRangeEnd(c), new TextRun({ children: [new CommentReference(c)] })];

/** D-174: one of the RFP's own headings, with its number, carried into the response as Word's heading at its level. */
export const sectionHeading = (t: string, level: number) =>
  new Paragraph({
    heading: wordLevel(level),
    spacing: { before: level === 1 ? 480 : 360, after: 120 },
    children: [text(t, { size: level === 1 ? 32 : level === 2 ? 28 : 24, bold: true, color: level >= 3 ? BRIGHT : DARK })],
  });

/** D-204: a thread's comments (their ids in the file) on some words of an answer. */
export interface WordRange {
  quote: string;
  ids: number[];
}

/**
 * One paragraph per line (D-280): TSI's Word styles are paragraph styles, so never a line break inside one.
 * D-060: **bold** and *italic* become real bold and italic runs, and read back as the same
 * marks (upload.ts). Bullets and numbers stay as the typed "• " and "1. ", so a copy that
 * comes back unedited matches its words exactly. D-204: each range whose words are inside one
 * paragraph carries its comments on those words; `placed` says which ones found their words.
 */
function bodyParagraphs(body: string, ranges: readonly WordRange[] = [], figures?: ReadonlyMap<string, FigureFile>): { paragraphs: BodyPart[]; placed: Set<number> } {
  const placed = new Set<number>();
  // D-233: a graphic's line is its picture, where the file has one; a graphic no longer on the RFP isn't written.
  const blocks = linesAndTables(xmlSafe(body))
    .filter((b) => b.trim())
    .filter((b) => !figureOf(b) || figures?.has(figureOf(b)!));
  if (!blocks.length) return { paragraphs: [new Paragraph({ spacing: { after: 120 }, children: [text("")] })], placed };
  const paragraphs = blocks.map((block) => {
    const figure = figureOf(block);
    if (figure) return figureParagraph(figures!.get(figure)!);
    const table = wholeTable(block);
    if (table) return tableOf(table);
    const styled = paragraphStyleOf(block);
    if (styled?.style) return new Paragraph({ style: paragraphStyle(styled.style).word, children: parseInline(styled.text).map((s) => new TextRun({ text: s.text, bold: s.bold || undefined, italics: s.italic || undefined, ...inStyle(s) })) });
    // D-653: a style that is not offered prints as Body text.
    if (styled) block = styled.text;
    const head = headingOf(block);
    // D-276: TSI Heading 1 or 2, read back as the same "#" line (upload.ts). Its words take no comments.
    if (head) return new Paragraph({ style: headingStyle(head.level).word, children: parseInline(head.text).map((s) => new TextRun({ text: s.text, bold: s.bold || undefined, italics: s.italic || undefined, ...inStyle(s) })) });
    const lines = block.split("\n").map((line) => {
      const spans = parseInline(line);
      return spans.length ? spans : [{ text: "" }];
    });
    // The words as Word shows them, where the quotes are found: a line break is one character.
    const visible = lines.map((spans) => spans.map((s) => s.text).join("")).join("\n");
    const starts = new Map<number, number[]>();
    const ends = new Map<number, number[]>();
    ranges.forEach((r, i) => {
      if (placed.has(i)) return;
      const hit = findQuote(visible, r.quote);
      if (!hit) return;
      placed.add(i);
      starts.set(hit.start, [...(starts.get(hit.start) ?? []), ...r.ids]);
      ends.set(hit.end, [...(ends.get(hit.end) ?? []), ...r.ids]);
    });
    const cuts = [...new Set([...starts.keys(), ...ends.keys()])].sort((a, b) => a - b);
    const children: ParagraphChild[] = [];
    let at = 0;
    lines.forEach((spans, i) => {
      if (i > 0) at++; // the line break
      let first = i > 0;
      for (const s of spans) {
        const from = at;
        const to = at + s.text.length;
        const points = [from, ...cuts.filter((c) => c > from && c < to), to];
        for (let k = 0; k < points.length - 1; k++) {
          const a = points[k];
          const b = points[k + 1];
          for (const id of starts.get(a) ?? []) children.push(new CommentRangeStart(id));
          children.push(new TextRun({ text: s.text.slice(a - from, b - from), font: FONT, size: 21, color: INK, bold: s.bold || undefined, italics: s.italic || undefined, break: first ? 1 : undefined, ...inStyle(s) }));
          first = false;
          for (const id of ends.get(b) ?? []) children.push(...commentEnd(id));
        }
        at = to;
      }
    });
    return new Paragraph({ spacing: { after: 120 }, children });
  });
  return { paragraphs, placed };
}

/** D-278: the block is one table, or null. */
function wholeTable(block: string): TableBlock | null {
  const lines = block.split("\n");
  const t = tableAt(lines, 0);
  return t && t.end === lines.length ? t.block : null;
}

/** D-278: every line is its own block (D-280), but a table's rows stay together as one. */
function linesAndTables(body: string): string[] {
  const lines = body.split("\n");
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const t = tableAt(lines, i);
    out.push(t ? lines.slice(i, t.end).join("\n") : lines[i]);
    if (t) i = t.end - 1;
  }
  return out;
}

/**
 * D-278: a table in the answer, drawn as the templates' TSI Table: a navy header row (repeated on a
 * new page) and banded rows when it has a header, labels and values white with the label column bold.
 * upload.ts reads it back as the same table lines; its words take no comments.
 */
function tableOf(t: TableBlock): Table {
  const width = Math.max(1, ...t.rows.map((r) => r.length));
  const labels = !t.header && width > 1;
  const edge = { style: BorderStyle.SINGLE, size: 4, color: BRIGHT };
  const inside = { style: BorderStyle.SINGLE, size: 4, color: RULE };
  const share = (c: number) => (labels ? (c === 0 ? 35 : Math.floor(65 / (width - 1))) : Math.floor(100 / width));
  return new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    borders: { top: edge, bottom: edge, left: edge, right: edge, insideHorizontal: inside, insideVertical: inside },
    rows: rowSlots(t).map((slots, i) => {
      const head = t.header && i === 0;
      const band = t.header && i > 0 && i % 2 === 0;
      return new TableRow({
        tableHeader: head || undefined,
        children: slots.map((s) => {
          const strong = head || (labels && s.col === 0);
          const color = head ? "FFFFFF" : strong ? DARK : INK;
          const lines = s.kind === "cell" ? s.text.split("\n") : [""];
          const down = s.kind === "below" ? VerticalMergeType.CONTINUE : s.down > 1 ? VerticalMergeType.RESTART : undefined;
          return new TableCell({
            width: { size: Array.from({ length: s.across }, (_, k) => share(s.col + k)).reduce((a, b) => a + b, 0), type: WidthType.PERCENTAGE },
            ...(s.across > 1 ? { columnSpan: s.across } : {}),
            ...(down ? { verticalMerge: down } : {}),
            verticalAlign: VerticalAlign.TOP,
            margins: { top: 60, bottom: 60, left: 100, right: 100 },
            ...(head ? { shading: { type: ShadingType.CLEAR, fill: DARK, color: "auto" } } : band ? { shading: { type: ShadingType.CLEAR, fill: "ECF4FE", color: "auto" } } : {}),
            children: [
              new Paragraph({
                children: lines.flatMap((line, k) =>
                  parseInline(line).map((r, n) => new TextRun({ text: r.text, font: FONT, size: 18, color, bold: strong || r.bold || undefined, italics: r.italic || undefined, break: k > 0 && n === 0 ? 1 : undefined, ...inStyle(r) })),
                ),
              }),
            ],
          });
        }),
      });
    }),
  });
}

/** D-233: a graphic in an answer, its own paragraph, with alt text naming the exhibit so it is known when the file comes back. */
export function figureParagraph(f: FigureFile): Paragraph {
  return new Paragraph({
    spacing: { after: 120 },
    children: [new ImageRun({ type: f.type, data: f.bytes, transformation: shownSize(f), altText: { name: f.name, title: figureAlt(f.exhibit_id), description: f.name } })],
  });
}

/** An item's words inside a tagged content control, so an edited copy can be matched back. Its graphics go in at their spots (D-233). */
export function taggedBody(
  tag: Parameters<typeof formatTag>[0],
  alias: string,
  words: string,
  ranges: readonly WordRange[] = [],
  figures?: ReadonlyMap<string, FigureFile>,
): { paragraphs: BodyPart[]; placed: Set<number> } {
  const marker = (t: string) => new Paragraph({ children: [text(t)] });
  const { paragraphs, placed } = bodyParagraphs(textForMode(words, tag.mode), ranges, figures);
  return { paragraphs: [marker(START(formatTag(tag), alias)), ...paragraphs, marker(END)], placed };
}

/** Cover, body and the footer every TSI document carries, packed, with the controls wrapped. */
export async function brandedDocx(
  cover: { title: string; subtitle: string; lines: string[] },
  body: BodyPart[],
  comments: ICommentOptions[] = [],
  /** D-204: the paragraph id each comment carries, by its id in the file, so it is known when it comes back. */
  keys: ReadonlyMap<number, string> = new Map(),
): Promise<Buffer> {
  const logo = path.join(process.cwd(), "public", "brand", "TSI_Primary_White.png");
  const children: BodyPart[] = [
    // The primary logo is white, so it needs the dark blue behind it.
    new Paragraph({ alignment: AlignmentType.CENTER, shading: { type: ShadingType.CLEAR, fill: DARK, color: "auto" }, spacing: { before: 240, after: 480 }, children: [logoRun(logo, 190)] }),
    new Paragraph({ spacing: { after: 120 }, children: [text(cover.title, { size: 40, bold: true, color: DARK })] }),
    para(cover.subtitle, { size: 24, color: BRIGHT, bold: true, after: 240 }),
    ...cover.lines.map((l, i) => para(l, { size: 19, color: GREY, after: i === cover.lines.length - 1 ? 480 : 60 })),
    ...body,
  ];
  const doc = new Document({
    styles: {
      default: { document: { run: { font: FONT, size: 21 } } },
      // D-276: the headings inside an answer, named as the proposal templates name them; no outline level, so no table of contents entry.
      paragraphStyles: [
        { id: headingStyle(1).word, name: headingStyle(1).wordName, next: "Normal", quickFormat: true, run: { font: FONT, size: 26, bold: true, color: BRIGHT }, paragraph: { spacing: { before: 240, after: 120 }, keepNext: true } },
        { id: headingStyle(2).word, name: headingStyle(2).wordName, next: "Normal", quickFormat: true, run: { font: FONT, size: 22, bold: true, color: BRIGHT }, paragraph: { spacing: { before: 200, after: 120 }, keepNext: true } },
        { id: headingStyle(3).word, name: headingStyle(3).wordName, next: "Normal", quickFormat: true, run: { font: FONT, size: 21, bold: true, color: BRIGHT }, paragraph: { spacing: { before: 160, after: 80 }, keepNext: true } },
        ...markedStyles(),
      ],
      characterStyles: characterStyles(),
    },
    ...(comments.length ? { comments: { children: comments } } : {}),
    sections: [
      {
        properties: { page: { size: { width: PAGE_W, height: PAGE_H }, margin: { top: 1080, bottom: 1000, left: MARGIN, right: MARGIN, footer: 480 } } },
        footers: {
          default: new Footer({
            children: [
              new Paragraph({
                alignment: AlignmentType.CENTER,
                border: { top: { style: BorderStyle.SINGLE, size: 4, color: RULE, space: 8 } },
                children: [
                  // The long company name appears exactly once, here (VoiceDNA).
                  text("© 2026 Transworld Systems Inc.  |  Confidential and proprietary  |  ", { size: 15, color: GREY }),
                  new TextRun({ children: [PageNumber.CURRENT], font: FONT, size: 15, color: GREY }),
                ],
              }),
            ],
          }),
        },
        children,
      },
    ],
  });
  return wrapControls(await Packer.toBuffer(doc), keys);
}

const STATUS_WORDS: Record<string, string> = {
  drafted: "drafted",
  needs_source: "sent back for a source",
  needs_domain_review: "in review",
  owner_review: "in owner review",
  approved: "approved",
  final: "final",
};

/** The cover's line when the team's comments travel (word-extras.ts knows it as the app's own words). */
export const COMMENTS_LINE = "Comments from the team are on the words they are about; reply, add or resolve them in Word and they come back when the file is uploaded to the RFP.";

const safeName = (s: string) => s.replace(/[\\/:*?"<>|]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 80);
const day = () => teamDay();

/**
 * A working copy of an RFP's answers for editing outside the app: every question in order,
 * the latest version of each (drafts included), and an empty control where nothing is
 * written yet, so a person can answer it in Word. `requirement_ids` narrows it to some answers.
 */
export async function answersWorkingCopy(
  db: Db,
  rfp_id: string,
  opts: {
    requirement_ids?: string[];
    /** Writer view W3: the Document's margin notes, as a Word comment on each question they belong to. */
    notes?: ReadonlyMap<string, string[]>;
  } = {},
): Promise<{ buffer: Buffer; file_name: string; count: number; requirement_ids: string[]; comments: number }> {
  const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  if (!rfp) throw new Error("No such RFP.");
  const latest = latestResponses(db, rfp_id);
  const untouched = untouchedAi(db, rfp_id);
  const where = opts.requirement_ids?.length
    ? and(eq(requirements.rfp_id, rfp_id), inArray(requirements.requirement_id, opts.requirement_ids))
    : and(eq(requirements.rfp_id, rfp_id), eq(requirements.kind, "question"));
  const questions = db.select().from(requirements).where(where).orderBy(asc(requirements.ordinal), sql`rowid`).all().filter((r) => !isHeading(r));
  if (!questions.length) throw new Error("No questions to export.");

  const body: BodyPart[] = [];
  const fix = labelFixer(db, rfp_id);
  const named = rowNamer(db, rfp_id);
  const printed = printedLabels(db, rfp_id);
  // D-174: the RFP's own headings go above the questions under them, each once.
  const ordered = inDocumentOrder(db, rfp_id);
  const paths = headingPaths(ordered);
  const levels = headingLevels(ordered);
  const written = new Set<string>();
  // D-221: so does a row marked Lead-in, word for word, outside every answer's box.
  const leads = leadIns(ordered, fix);
  const leadsWritten = new Set<string>();
  const comments: ICommentOptions[] = [];
  const keys = new Map<number, string>();
  // D-204: every open thread goes out as Word comments under their authors, on its words in the box.
  const threads = threadsForWord(db, rfp_id, questions.map((q) => q.requirement_id));
  // D-233: the pictures the answers show, read once.
  const figures = figureFiles(db, rfp_id);
  let people = 0;
  // D-250: an answer bound for the buyer's spreadsheet says which sheet and cell, so the person in Word knows where it lands.
  const places = destinations(db, rfp_id);
  for (const q of questions) {
    const answer = latest.get(q.requirement_id);
    const label = named(q);
    const path = paths.get(q.requirement_id) ?? [];
    for (const h of headingsToWrite(path, written)) body.push(sectionHeading(printedHeading(h, printed), levels.get(h.requirement_id) ?? levelOf(h)));
    const lead = leadInToWrite(leads, q.requirement_id, leadsWritten);
    if (lead) body.push(para([lead.label, printable(lead.text)].filter(Boolean).join(" ")));
    // The app's note sits on the question, outside the answer's box, so it never becomes part of the words that come back.
    const notes = opts.notes?.get(q.requirement_id) ?? [];
    const onQuestion: number[] = [];
    if (notes.length) onQuestion.push(comments.push({ id: comments.length, author: APP_AUTHOR, initials: "S", children: notes.map((n) => new Paragraph({ children: [new TextRun(xmlSafe(n))] })) }) - 1);
    const ranges: WordRange[] = [];
    const whole: number[][] = [];
    for (const t of threads.get(q.requirement_id) ?? []) {
      let root: number | undefined;
      const ids = t.comments.map((c) => {
        const id = comments.length;
        comments.push({
          id,
          author: xmlSafe(c.author),
          initials: initialsOf(c.author),
          date: c.at,
          ...(root === undefined ? {} : { parentId: root }),
          children: xmlSafe(c.body).split("\n").map((line) => new Paragraph({ children: [new TextRun(line)] })),
        });
        keys.set(id, c.key);
        root ??= id;
        people++;
        return id;
      });
      if (t.quote && answer) ranges.push({ quote: t.quote, ids });
      else whole.push(ids);
    }
    const box = taggedBody({ target_type: "response_item", target_id: q.requirement_id, version: answer?.version ?? 0, mode: "w" as TagMode }, `Answer ${label}`, answer?.response_text ?? "", ranges, figures);
    // Words no longer in one paragraph of the box: the thread goes on the question line, as a whole-answer one does.
    ranges.forEach((r, i) => {
      if (!box.placed.has(i)) whole.push(r.ids);
    });
    body.push(heading(`${label} · ${questionWords(q)}`, questionLevel(path, levels), [...onQuestion, ...whole.flat()]));
    const cell = q.answer_slot && fillsSheet(places.get(q.requirement_id)) ? `Goes in the buyer's spreadsheet, sheet ${q.answer_slot.sheet}, cell ${q.answer_slot.cell}` : null;
    const facts = [answer ? `Version ${answer.version}, ${STATUS_WORDS[answer.status] ?? answer.status}` : "No answer yet: write it in the box below", q.character_limit ? `${q.character_limit.toLocaleString()} character limit` : null, cell].filter(Boolean);
    body.push(para(facts.join(" · "), { size: 17, color: GREY, italics: true, after: answer && untouched.has(answer.response_item_id) ? 40 : 80 }));
    // The page's own sentence, approved or not; it never says "approved".
    if (answer && untouched.has(answer.response_item_id)) body.push(para(AI_UNTOUCHED_LINE, { size: 17, color: GREY, italics: true, after: 80 }));
    body.push(...box.paragraphs);
  }

  const one = questions.length === 1 ? questions[0] : null;
  const plain = await brandedDocx(
    {
      title: rfp.rfp_name,
      subtitle: one ? `Answer ${fix(one.source_label) ?? ""}`.trim() : rfp.issuer_name,
      lines: [
        `Working copy, ${day()}.`,
        "Edit the answers in their boxes, with Track Changes on if you like. Citations show as [S1]; keep them where they belong. Upload this file back to the RFP to review each change.",
        ...(comments.some((c) => c.author === APP_AUTHOR) ? ["The app's notes on the words are Word comments on their questions. They stay in this file; fix the words, and the checks run again when it comes back."] : []),
        ...(people ? [COMMENTS_LINE] : []),
      ],
    },
    body,
    comments,
    keys,
  );
  // D-575: the answers read in the response's document format, so a writer sees them as they will print.
  const buffer = await formatDocx(plain, documentFormat(db, rfp_id).format, { coverSection: false });
  const file_name = `${safeName(rfp.solicitation_number ? `RFP ${rfp.solicitation_number}` : rfp.rfp_name)} - ${one ? `answer ${safeName(fix(one.source_label) ?? "1")}` : "working copy"} - ${day()}.docx`;
  return { buffer, file_name, count: questions.length, requirement_ids: questions.map((q) => q.requirement_id), comments: people };
}

/** Library entries at their current version, for editing outside the app. */
export async function libraryWorkingCopy(db: Db, content_item_ids: string[]): Promise<{ buffer: Buffer; file_name: string; count: number }> {
  if (!content_item_ids.length) throw new Error("No entries to export.");
  const items = db.select().from(content_items).where(inArray(content_items.content_item_id, content_item_ids)).all();
  const order = new Map(content_item_ids.map((id, i) => [id, i]));
  items.sort((a, b) => (order.get(a.content_item_id) ?? 0) - (order.get(b.content_item_id) ?? 0));
  const editable = items.filter((i) => i.origin !== "document_library");
  if (!editable.length) throw new Error("Shelf documents are edited in their files, not here.");

  const body: BodyPart[] = [];
  for (const item of editable) {
    body.push(heading(item.title));
    body.push(para(`Version ${item.version}, ${item.trust_status.replace(/_/g, " ")}`, { size: 17, color: GREY, italics: true, after: 80 }));
    body.push(...taggedBody({ target_type: "content_item", target_id: item.content_item_id, version: item.version, mode: "w" }, "Library entry", item.content_text_or_reference).paragraphs);
  }
  const one = editable.length === 1 ? editable[0] : null;
  const buffer = await brandedDocx(
    {
      title: one ? one.title : "Library entries",
      subtitle: "TSI answer library",
      lines: [`Working copy, ${day()}.`, "Edit the words in their boxes. Upload this file back to the Library to review each change; an approved entry goes back to review when its words change."],
    },
    body,
  );
  const file_name = one ? `${safeName(one.title)} - ${day()}.docx` : `Library entries (${editable.length}) - ${day()}.docx`;
  return { buffer, file_name, count: editable.length };
}

/**
 * D-250: the Portal answers document. Each question whose answer goes in the buyer's portal, in the RFP's
 * order, its answer as plain text to copy into the portal's field, with its length against any limit.
 * Nothing in it comes back: the portal is where the words go, so it carries no answer boxes.
 */
export async function portalAnswers(db: Db, rfp_id: string, requirement_ids: readonly string[]): Promise<{ buffer: Buffer; file_name: string; count: number; approved: number }> {
  const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  if (!rfp) throw new Error("No such RFP.");
  const wanted = new Set(requirement_ids);
  const questions = inDocumentOrder(db, rfp_id).filter((r) => wanted.has(r.requirement_id) && r.kind === "question");
  if (!questions.length) throw new Error("No answers go in the buyer's portal.");
  const latest = latestResponses(db, rfp_id);
  const fix = labelFixer(db, rfp_id);
  const body: BodyPart[] = [];
  let approved = 0;
  for (const q of questions) {
    const answer = latest.get(q.requirement_id);
    const ok = isApprovedStatus(answer?.status);
    if (ok) approved++;
    const words = answer ? textForMode(plainText(answer.response_text), "s").trim() : "";
    const length = words.length;
    const limit = q.character_limit ? `${length.toLocaleString()} of ${q.character_limit.toLocaleString()} characters${length > q.character_limit ? ", over the limit" : ""}` : `${length.toLocaleString()} characters`;
    body.push(heading([fix(q.source_label), questionWords(q)].filter(Boolean).join(" · "), 2));
    body.push(para([!answer ? "No answer yet" : ok ? "Approved" : "Not approved yet", words ? limit : null].filter(Boolean).join(" · "), { size: 17, color: GREY, italics: true, after: 80 }));
    const lines = words.split("\n").filter((l) => l.trim());
    for (const line of lines.length ? lines : [" "]) body.push(new Paragraph({ spacing: { after: 120 }, children: [new TextRun(xmlSafe(line))] }));
  }
  const buffer = await brandedDocx(
    {
      title: rfp.rfp_name,
      subtitle: "Portal answers",
      lines: [`${day()}.`, "Each answer that goes in the buyer's portal, as plain text to copy into its field. Edits made here do not come back to the RFP: change an answer in Signet and download this again."],
    },
    body,
  );
  const file_name = `${safeName(rfp.solicitation_number ? `RFP ${rfp.solicitation_number}` : rfp.rfp_name)} - portal answers - ${day()}.docx`;
  return { buffer, file_name, count: questions.length, approved };
}
