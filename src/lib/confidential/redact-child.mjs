// D-494: makes the public copy of one PDF in a child process of its own (`redact.ts` starts and
// guards it). Every page is drawn to a picture, the boxes are burned into its pixels, and the
// picture is read back by the OCR engine. The new PDF holds only those pictures and, as an
// invisible layer, exactly the words read back off them: nothing of the source file's text,
// fonts, forms, links, attachments or properties. Then the new file is opened again from its
// bytes and checked: its text, and each box drawn again, for `redact.ts` to judge.
// Plain JS on purpose: the child loads this file as is, outside the Next build.
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { createCanvas } from "@napi-rs/canvas";
import { PDFDocument, PDFName, StandardFonts, TextRenderingMode, beginText, endText, moveText, setCharacterSqueeze, setFontAndSize, setTextRenderingMode, showText } from "pdf-lib";
import { pageScale, startOcrWorker } from "../ingest/passages/ocr-engine.mjs";
import { sureRects, unreadPlaces } from "./unread-places.mjs";

const { input, output, boxes, keep, dpi, maxSide, maxPixels, jpegQuality, placeInk, wordFloor } = JSON.parse(process.argv[2]);

const send = (m) => new Promise((resolve) => (process.send ? process.send(m, () => resolve()) : resolve()));
const rssMb = () => Math.round(process.memoryUsage().rss / (1024 * 1024));
const beat = setInterval(() => send({ type: "rss", mb: rssMb() }), 500);

/** A box grows by this much (points) on every side, so a glyph's edge is never left showing. */
const PAD = 1.5;
/** Pixels in from a box's edge that its check skips (the picture's compression softens edges). */
const INSET = 3;
// The 14 standard fonts a PDF may name without carrying them (Helvetica, Times) are drawn from pdf.js's own
// files, never from the system's: a server with no fonts would otherwise draw their words as nothing.
const standardFontDataUrl = path.join(path.dirname(createRequire(import.meta.url).resolve("pdfjs-dist/package.json")), "standard_fonts") + path.sep;
const open = (data) => getDocument({ data, isEvalSupported: false, disableFontFace: true, useSystemFonts: false, standardFontDataUrl, verbosity: 0 });
/** Letters and digits in a string. */
const letters = (t) => (String(t).match(/[\p{L}\p{N}]/gu) ?? []).length;
const lum = (d, i) => 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];

/** A box in the page's own space (origin bottom left) as whole pixels on the drawn picture. */
function toPixels(viewport, b) {
  const [ax, ay] = viewport.convertToViewportPoint(b.x0 - PAD, b.y0 - PAD);
  const [bx, by] = viewport.convertToViewportPoint(b.x1 + PAD, b.y1 + PAD);
  const x0 = Math.max(0, Math.floor(Math.min(ax, bx)));
  const y0 = Math.max(0, Math.floor(Math.min(ay, by)));
  return { x0, y0, x1: Math.min(Math.ceil(viewport.width), Math.ceil(Math.max(ax, bx))), y1: Math.min(Math.ceil(viewport.height), Math.ceil(Math.max(ay, by))) };
}

/**
 * Of the pixels inside `r`, the share that is dark. The inset shrinks for a thin box so at least one
 * row and column is always looked at; a box with no pixels at all counts as not dark (fail closed).
 */
function darkShare(data, width, r) {
  const ix = Math.max(0, Math.min(INSET, Math.floor((r.x1 - r.x0 - 1) / 2)));
  const iy = Math.max(0, Math.min(INSET, Math.floor((r.y1 - r.y0 - 1) / 2)));
  let dark = 0;
  let all = 0;
  for (let y = r.y0 + iy; y < r.y1 - iy; y++)
    for (let x = r.x0 + ix; x < r.x1 - ix; x++) {
      all++;
      if (lum(data, (y * width + x) * 4) < 80) dark++;
    }
  return all ? dark / all : 0;
}

/** The words of one read, with their boxes, each moved by (dx, dy) and divided by `zoom`. */
function wordsOf(read, dx = 0, dy = 0, zoom = 1) {
  const words = [];
  for (const block of read.data.blocks ?? [])
    for (const paragraph of block.paragraphs ?? [])
      for (const line of paragraph.lines ?? [])
        for (const w of line.words ?? []) {
          const text = String(w.text ?? "").trim();
          if (!text) continue;
          const b = w.bbox;
          words.push({ text, conf: Math.round(Number(w.confidence) || 0), bbox: { x0: dx + b.x0 / zoom, y0: dy + b.y0 / zoom, x1: dx + b.x1 / zoom, y1: dy + b.y1 / zoom } });
        }
  return words;
}

/** A place is cut out with this margin and drawn this much larger for its second read. */
const PLACE_PAD = 12;
const PLACE_ZOOM = 2;

let worker = null;
let source = null;
let made = null;
try {
  source = open(new Uint8Array(fs.readFileSync(input)));
  const doc = await source.promise;
  worker = await startOcrWorker();
  const out = await PDFDocument.create({ updateMetadata: false });
  const font = await out.embedFont(StandardFonts.Helvetica);
  const writable = new Set(font.getCharacterSet());
  const drawn = [];

  for (let n = 1; n <= doc.numPages; n++) {
    const page = await doc.getPage(n);
    try {
      const base = page.getViewport({ scale: 1 });
      // The source's own text outside the boxes: what the picture must show, so a page drawn as nothing is caught.
      const sourceText = (await page.getTextContent()).items.filter((i) => {
        const [x, y] = [i.transform?.[4] ?? 0, i.transform?.[5] ?? 0];
        return !(boxes[n] ?? []).some((b) => x >= b.x0 - PAD && x <= b.x1 + PAD && y >= b.y0 - PAD && y <= b.y1 + PAD);
      });
      const expected = sourceText.reduce((t, i) => t + letters(i.str ?? ""), 0);
      const scale = pageScale(base, { dpi, maxSide, maxPixels });
      const viewport = page.getViewport({ scale });
      const width = Math.ceil(viewport.width);
      const height = Math.ceil(viewport.height);
      const canvas = createCanvas(width, height);
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "white";
      ctx.fillRect(0, 0, width, height);
      await page.render({ canvasContext: ctx, viewport, canvas }).promise;
      // The boxes go into the pixels themselves: nothing of what was under them is kept.
      const rects = (boxes[n] ?? []).map((b) => ({ item: b.item, ...toPixels(viewport, b) }));
      ctx.fillStyle = "black";
      for (const r of rects) ctx.fillRect(r.x0, r.y0, r.x1 - r.x0, r.y1 - r.y0);

      const pixels = ctx.getImageData(0, 0, width, height).data;
      const kept = (keep?.[n] ?? []).map((b) => toPixels(viewport, b));
      const words = wordsOf(await worker.recognize(canvas.toBuffer("image/png"), {}, { blocks: true }));
      // Writing the engine passed over on its first read (a table cell is the usual case) is read again on its own.
      const missed = unreadPlaces(pixels, width, height, [...rects, ...kept, ...sureRects(words, wordFloor)], placeInk);
      if (missed.length) {
        for (const p of missed) {
          const x0 = Math.max(0, p.x0 - PLACE_PAD);
          const y0 = Math.max(0, p.y0 - PLACE_PAD);
          const w = Math.min(width, p.x1 + PLACE_PAD) - x0;
          const h = Math.min(height, p.y1 + PLACE_PAD) - y0;
          const crop = createCanvas(w * PLACE_ZOOM, h * PLACE_ZOOM);
          const c = crop.getContext("2d");
          c.drawImage(canvas, x0, y0, w, h, 0, 0, w * PLACE_ZOOM, h * PLACE_ZOOM);
          // A black box beside the words makes the engine misread them, so the second read sees white there.
          c.fillStyle = "white";
          for (const r of rects) c.fillRect((r.x0 - x0) * PLACE_ZOOM, (r.y0 - y0) * PLACE_ZOOM, (r.x1 - r.x0) * PLACE_ZOOM, (r.y1 - r.y0) * PLACE_ZOOM);
          words.push(...wordsOf(await worker.recognize(crop.toBuffer("image/png"), {}, { blocks: true }), x0, y0, PLACE_ZOOM));
        }
      }
      // What is still unread after that cannot be checked, so the page is refused (`redact.ts`).
      const unread = unreadPlaces(pixels, width, height, [...rects, ...kept, ...sureRects(words, wordFloor)], placeInk).length;
      const confidence = words.length ? Math.round(words.reduce((t, w) => t + w.conf, 0) / words.length) : 0;

      // The page as the picture alone, the size the source page shows at (its turn applied).
      const pw = base.width;
      const ph = base.height;
      const outPage = out.addPage([pw, ph]);
      const image = await out.embedJpg(canvas.toBuffer("image/jpeg", jpegQuality));
      outPage.drawImage(image, { x: 0, y: 0, width: pw, height: ph });
      // The invisible layer: exactly the words read back, where they sit on the picture, so search and screen readers work.
      const layer = [];
      const key = outPage.node.newFontDictionary("F0", font.ref);
      // Every word read goes to the leak check; only the words the engine is sure of go into the layer.
      for (const w of words) {
        if (w.conf < wordFloor) continue;
        const text = [...w.text].filter((ch) => writable.has(ch.codePointAt(0))).join("");
        if (!text) continue;
        const size = Math.max((w.bbox.y1 - w.bbox.y0) / scale, 1);
        const natural = font.widthOfTextAtSize(text, size);
        const squeeze = natural > 0 ? (100 * (w.bbox.x1 - w.bbox.x0)) / scale / natural : 100;
        outPage.pushOperators(beginText(), setFontAndSize(key, size), setTextRenderingMode(TextRenderingMode.Invisible), setCharacterSqueeze(squeeze), moveText(w.bbox.x0 / scale, ph - w.bbox.y1 / scale), showText(font.encodeText(text)), endText());
        layer.push(text);
      }
      // pdf-lib adds an empty list of links to every page it touches; the copy has none, so it says none.
      outPage.node.delete(PDFName.of("Annots"));
      const read = words.filter((w) => w.conf >= wordFloor).reduce((t, w) => t + letters(w.text), 0);
      drawn.push({ page: n, scale, width, height, rects, unread, expected, read, confidence, words: words.map((w) => ({ text: w.text, conf: w.conf })), layer: layer.join(" ") });
      await send({ type: "page", phase: "draw", page: n, mb: rssMb() });
    } finally {
      page.cleanup();
    }
  }

  const bytes = await out.save({ useObjectStreams: false });
  fs.writeFileSync(output, bytes);

  // The check reads the new file from its bytes, as anyone would: its text, and every box drawn again.
  made = open(new Uint8Array(bytes));
  const check = await made.promise;
  for (const d of drawn) {
    const page = await check.getPage(d.page);
    try {
      const content = await page.getTextContent();
      d.text = content.items.map((i) => i.str ?? "").join(" ");
      const viewport = page.getViewport({ scale: d.scale });
      const canvas = createCanvas(d.width, d.height);
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "white";
      ctx.fillRect(0, 0, d.width, d.height);
      await page.render({ canvasContext: ctx, viewport, canvas }).promise;
      const pixels = ctx.getImageData(0, 0, d.width, d.height).data;
      d.boxes = d.rects.map((r) => ({ item: r.item, dark: darkShare(pixels, d.width, r) }));
      delete d.rects;
      await send({ type: "page", phase: "check", page: d.page, mb: rssMb() });
    } finally {
      page.cleanup();
    }
  }
  await send({ type: "done", result: { pageCount: doc.numPages, pages: drawn } });
} catch (err) {
  await send({ type: "error", message: err instanceof Error ? err.message : String(err) });
} finally {
  clearInterval(beat);
  await worker?.terminate().catch(() => {});
  await source?.destroy().catch(() => {});
  await made?.destroy().catch(() => {});
  process.exit(0);
}
