import fs from "node:fs";
import path from "node:path";
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream, PDFRef, PDFStream } from "pdf-lib";
import { runGuardedChild, type ChildWords } from "@/lib/proc/guarded-child";
import { checkable, readableIn } from "./leak-match";

/**
 * D-494: the public copy of one PDF. Every page becomes a picture with its boxes burned into the
 * pixels, and the only text the copy holds is what the OCR engine reads back off those pictures,
 * as an invisible layer (Connor's choice C-3). Then the copy is checked, and refused, never
 * passed, when anything fails: a blacked-out item can still be read (in the read-back or in the
 * file's own text, exactly or near enough to be a misread), a box is not solid on the page drawn
 * again, a page shows writing the engine could not read or reads it with too little sureness, or the file holds anything but
 * the pictures and that layer (forms, links, attachments, properties, other fonts).
 */

/** A box in the page's own space: points, origin bottom left, as pdf.js gives a word's place. */
export interface RedactBox {
  page: number;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface RedactItem {
  id: string;
  /** How a person names it ("Direct phone and email of TSI staff"); never the words themselves. */
  label: string;
  /** The words blacked out, when it is text. Present: they must not be readable anywhere in the copy. A picture (a signature, a logo) has none. */
  words?: string;
  boxes: RedactBox[];
}

export type RedactProblemKind = "too_short" | "no_page" | "readable" | "not_covered" | "unclear" | "not_clean" | "stopped";

export interface RedactProblem {
  kind: RedactProblemKind;
  message: string;
  item_id?: string;
  page?: number;
}

export type RedactResult = { ok: true; path: string; pages: number } | { ok: false; problems: RedactProblem[] };

export const REDACT_LIMITS = {
  /** Drawn at 200 dpi: sharp enough to read back reliably, and to print. */
  dpi: 200,
  maxSide: 2400,
  maxPixels: 2400 * 3300,
  jpegQuality: 85,
  pageTimeoutMs: 90_000,
  totalTimeoutMs: 40 * 60_000,
  memoryLimitMb: 1536,
  /** A page the engine read with less sureness than this (0 to 100) cannot prove what is gone from it. */
  confidenceFloor: 60,
  /** A word read with less sureness than this accounts for none of its ink and stays out of the layer; it is still checked for leaks. */
  wordFloor: 30,
  /** A page whose source text has at least `drawnMinLetters` letters outside the boxes must read back at least `drawnShare` of them; less means the page was not drawn as it shows (a missing font). */
  drawnMinLetters: 40,
  drawnShare: 0.25,
  /** Ink pixels (at 200 dpi) that make a place on the page writing, about one small character. A page with such a place the engine could not read, outside every box and every picture a person kept, is refused. */
  placeInk: 80,
  /** A box must be at least this share dark when the copy's page is drawn again. */
  minBoxDark: 0.98,
};

/** The child's source ships beside this file (the Dockerfile copies src/); the Next build doesn't bundle it. */
const CHILD = path.join(process.cwd(), "src/lib/confidential/redact-child.mjs");

const WORDS: ChildWords = {
  pageTimeout: "A page took more than 90 seconds to draw and read back, so the public copy was not made.",
  totalTimeout: "Making the public copy took too long, so it stopped. Split the file and try again.",
  memory: "Making the public copy needed more memory than the app allows, so it stopped. Split the file and try again.",
  failed: (detail) => (detail ? `The public copy could not be made: ${detail}` : "The public copy could not be made."),
  stoppedEarly: "Making the public copy stopped before it finished.",
};

/** What the child found on each page of the copy. */
export interface DrawnPage {
  page: number;
  confidence: number;
  words: Array<{ text: string; conf: number }>;
  /** The words written as the invisible layer, exactly: the ones read with at least `wordFloor` sureness. */
  layer: string;
  /** The copy's own text, read from its bytes. */
  text: string;
  /** Places on the page with ink the engine could not read, even on a second read of each place alone. */
  unread: number;
  /** Letters and digits in the source page's own text outside the boxes, and in the words read back with sureness. */
  expected: number;
  read: number;
  boxes: Array<{ item: string; dark: number }>;
}

export interface DrawnFile {
  pageCount: number;
  pages: DrawnPage[];
}

const quoteLabel = (item: RedactItem) => `"${item.label}"`;

/** What makes a run impossible before anything is drawn. */
export function beforeRun(items: readonly RedactItem[]): RedactProblem[] {
  const problems: RedactProblem[] = [];
  for (const item of items) {
    if (item.words !== undefined && !checkable(item.words))
      problems.push({ kind: "too_short", item_id: item.id, message: `${quoteLabel(item)} is too short for Signet to check that it is gone. Black out a longer piece around it.` });
    if (!item.boxes.length) problems.push({ kind: "no_page", item_id: item.id, message: `${quoteLabel(item)} has no box on any page.` });
  }
  return problems;
}

/** Spacing aside: pdf.js joins two words of the layer whose boxes touch, and that is the same text. */
const squash = (s: string) => s.replace(/\s+/g, "");

/** The judgment on a drawn copy. Pure: the child's report and the items in, every problem out. */
export function judge(items: readonly RedactItem[], drawn: DrawnFile, limits = REDACT_LIMITS): RedactProblem[] {
  const problems: RedactProblem[] = [];
  for (const item of items)
    for (const b of item.boxes)
      if (b.page < 1 || b.page > drawn.pageCount) problems.push({ kind: "no_page", item_id: item.id, page: b.page, message: `${quoteLabel(item)} names page ${b.page}, and the file has ${drawn.pageCount}.` });

  for (const p of drawn.pages) {
    if (p.expected >= limits.drawnMinLetters && p.read < p.expected * limits.drawnShare)
      problems.push({ kind: "unclear", page: p.page, message: `Signet could not draw page ${p.page} as it shows, so it cannot check it.` });
    else if (p.unread > 0)
      problems.push({ kind: "unclear", page: p.page, message: `Page ${p.page} shows writing or marks Signet could not read (${p.unread} ${p.unread === 1 ? "place" : "places"}). Black them out, or keep them as a picture.` });
    else if (p.words.length && p.confidence < limits.confidenceFloor)
      problems.push({ kind: "unclear", page: p.page, message: `Signet could not read page ${p.page} back clearly enough to check it.` });
    // The layer is exactly what was read back and checked; the file must say nothing else.
    if (squash(p.text) !== squash(p.layer)) problems.push({ kind: "not_clean", page: p.page, message: `Page ${p.page} of the copy holds text that was not read back off its picture.` });
    for (const box of p.boxes)
      if (box.dark < limits.minBoxDark) {
        const item = items.find((i) => i.id === box.item);
        problems.push({ kind: "not_covered", item_id: box.item, page: p.page, message: `The box for ${item ? quoteLabel(item) : "an item"} on page ${p.page} is not solid black.` });
      }
    const readBack = p.words.map((w) => w.text).join(" ");
    for (const item of items) {
      if (item.words === undefined) continue;
      if (readableIn(item.words, readBack) || readableIn(item.words, p.text) || readableIn(item.words, p.layer))
        problems.push({ kind: "readable", item_id: item.id, page: p.page, message: `${quoteLabel(item)} can still be read on page ${p.page}.` });
    }
  }
  return problems;
}

const CLEAN_CATALOG = new Set(["Type", "Pages"]);
const CLEAN_PAGE = new Set(["Type", "Parent", "MediaBox", "Contents", "Resources"]);
const CLEAN_IMAGE = new Set(["Type", "Subtype", "Width", "Height", "ColorSpace", "BitsPerComponent", "Filter", "Length", "Decode"]);

/** What the copy's file holds besides its pictures and their invisible layer. Empty when clean. */
export async function notClean(bytes: Uint8Array): Promise<string[]> {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const found: string[] = [];
  const keys = (d: PDFDict) => d.keys().map((k) => k.decodeText());
  for (const k of keys(doc.catalog)) if (!CLEAN_CATALOG.has(k)) found.push(`the file's ${k}`);
  const info = doc.context.trailerInfo.Info;
  if (info) {
    const dict = doc.context.lookup(info);
    if (dict instanceof PDFDict && dict.keys().length) found.push("document properties");
  }
  doc.getPages().forEach((page, i) => {
    for (const k of keys(page.node)) if (!CLEAN_PAGE.has(k)) found.push(`page ${i + 1}'s ${k}`);
    const res = page.node.Resources();
    if (!res) return;
    for (const k of keys(res)) if (!["Font", "XObject", "ProcSet", "ExtGState"].includes(k)) found.push(`page ${i + 1}'s ${k}`);
    const fonts = res.lookupMaybe(PDFName.of("Font"), PDFDict);
    for (const name of fonts?.keys() ?? []) {
      const f = fonts!.lookup(name, PDFDict);
      if (f.lookup(PDFName.of("BaseFont"))?.toString() !== "/Helvetica" || f.has(PDFName.of("FontFile2")) || f.has(PDFName.of("FontDescriptor"))) found.push(`page ${i + 1}'s font ${name.decodeText()}`);
    }
    const xobjects = res.lookupMaybe(PDFName.of("XObject"), PDFDict);
    for (const name of xobjects?.keys() ?? []) {
      const x = xobjects!.lookup(name);
      const dict = x instanceof PDFRawStream || x instanceof PDFStream ? x.dict : null;
      if (dict?.lookup(PDFName.of("Subtype"))?.toString() !== "/Image") found.push(`page ${i + 1}'s ${name.decodeText()}`);
      else for (const k of keys(dict)) if (!CLEAN_IMAGE.has(k)) found.push(`page ${i + 1}'s picture ${name.decodeText()} ${k}`);
    }
  });
  // Nothing hidden outside the pages either: every object is reachable from them.
  const reachable = new Set<string>();
  const walk = (o: unknown) => {
    if (o instanceof PDFRef) {
      if (reachable.has(o.toString())) return;
      reachable.add(o.toString());
      walk(doc.context.lookup(o));
    } else if (o instanceof PDFDict) for (const v of o.values()) walk(v);
    else if (o instanceof PDFArray) for (let i = 0; i < o.size(); i++) walk(o.get(i));
    else if (o instanceof PDFRawStream || o instanceof PDFStream) walk(o.dict);
  };
  walk(doc.context.trailerInfo.Root);
  for (const [ref] of doc.context.enumerateIndirectObjects()) if (!reachable.has(ref.toString())) found.push(`a loose object (${ref.toString()})`);
  return found;
}

/**
 * Makes the public copy of `input` at `output`, blacking out `items`. The copy is written only
 * when every check passes; otherwise nothing is written and every problem comes back named.
 */
export async function redactPdf(
  input: string,
  output: string,
  items: readonly RedactItem[],
  opts: {
    /** Pictures a person chose to keep (a logo, a chart). Trusted whole: their ink is never counted as unread writing, but words read inside them still go to the leak check. */
    keep?: readonly RedactBox[];
    limits?: typeof REDACT_LIMITS;
    env?: NodeJS.ProcessEnv;
  } = {},
): Promise<RedactResult> {
  const limits = opts.limits ?? REDACT_LIMITS;
  const first = beforeRun(items);
  if (first.length) return { ok: false, problems: first };

  const boxes: Record<number, Array<RedactBox & { item: string }>> = {};
  for (const item of items) for (const b of item.boxes) (boxes[b.page] ??= []).push({ ...b, item: item.id });
  const keep: Record<number, RedactBox[]> = {};
  for (const b of opts.keep ?? []) (keep[b.page] ??= []).push(b);
  const draft = `${output}.${process.pid}.making`;
  try {
    const run = await runGuardedChild<{ type: "page" }, DrawnFile>(
      CHILD,
      { input, output: draft, boxes, keep, placeInk: limits.placeInk, wordFloor: limits.wordFloor, dpi: limits.dpi, maxSide: limits.maxSide, maxPixels: limits.maxPixels, jpegQuality: limits.jpegQuality },
      { pageTimeoutMs: limits.pageTimeoutMs, totalTimeoutMs: limits.totalTimeoutMs, memoryLimitMb: limits.memoryLimitMb },
      WORDS,
      () => {},
      opts.env ? { env: opts.env } : {},
    );
    if (run.stop || !run.result) return { ok: false, problems: [{ kind: "stopped", message: run.stop?.message ?? WORDS.stoppedEarly }] };
    const problems = judge(items, run.result, limits);
    const dirty = await notClean(new Uint8Array(fs.readFileSync(draft)));
    if (dirty.length) problems.push({ kind: "not_clean", message: `The copy holds more than its pictures (${dirty.join(", ")}), so it was not made.` });
    if (problems.length) return { ok: false, problems };
    fs.renameSync(draft, output);
    return { ok: true, path: output, pages: run.result.pageCount };
  } finally {
    fs.rmSync(draft, { force: true });
  }
}
