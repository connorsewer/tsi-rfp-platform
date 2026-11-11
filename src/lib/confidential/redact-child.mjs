// D-494: makes the public copy of one PDF in a child process of its own (`redact.ts` starts and
// guards it). Every page is drawn to a picture, the boxes are burned into its pixels, and the
// picture is read back by the OCR engine. The new PDF holds only those pictures and, as an
// invisible layer, exactly the words read back off them: nothing of the source file's text,
// fonts, forms, links, attachments or properties. Then the new file is opened again from its
// bytes and checked: its text, and each box drawn again, for `redact.ts` to judge.
// Plain JS on purpose: the child loads this file as is, outside the Next build.
import fs from "node:fs";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { createCanvas } from "@napi-rs/canvas";
import { PDFDocument, PDFName, StandardFonts, TextRenderingMode, beginText, endText, moveText, setCharacterSqueeze, setFontAndSize, setTextRenderingMode, showText } from "pdf-lib";
import { pageScale, startOcrWorker } from "../ingest/passages/ocr-engine.mjs";

const { input, output, boxes, dpi, maxSide, maxPixels, jpegQuality } = JSON.parse(process.argv[2]);

const send = (m) => new Promise((resolve) => (process.send ? process.send(m, () => resolve()) : resolve()));
const rssMb = () => Math.round(process.memoryUsage().rss / (1024 * 1024));
const beat = setInterval(() => send({ type: "rss", mb: rssMb() }), 500);

/** A box grows by this much (points) on every side, so a glyph's edge is never left showing. */
const PAD = 1.5;
/** Pixels in from a box's edge that its check skips (the picture's compression softens edges). */
const INSET = 3;
const open = (data) => getDocument({ data, isEvalSupported: false, disableFontFace: true, verbosity: 0 });
const lum = (d, i) => 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];

/** A box in the page's own space (origin bottom left) as whole pixels on the drawn picture. */
function toPixels(viewport, b) {
  const [ax, ay] = viewport.convertToViewportPoint(b.x0 - PAD, b.y0 - PAD);
  const [bx, by] = viewport.convertToViewportPoint(b.x1 + PAD, b.y1 + PAD);
  const x0 = Math.max(0, Math.floor(Math.min(ax, bx)));
  const y0 = Math.max(0, Math.floor(Math.min(ay, by)));
  return { x0, y0, x1: Math.min(Math.ceil(viewport.width), Math.ceil(Math.max(ax, bx))), y1: Math.min(Math.ceil(viewport.height), Math.ceil(Math.max(ay, by))) };
}

/** Of the pixels inside `r` (less the inset), the share that is dark. */
function darkShare(data, width, r) {
  let dark = 0;
  let all = 0;
  for (let y = r.y0 + INSET; y < r.y1 - INSET; y++)
    for (let x = r.x0 + INSET; x < r.x1 - INSET; x++) {
      all++;
      if (lum(data, (y * width + x) * 4) < 80) dark++;
    }
  return all ? dark / all : 1;
}

/** Of the pixels outside every box, the share that is ink: how much a page with no words read back still shows. */
function inkShare(data, width, height, rects) {
  let ink = 0;
  let all = 0;
  for (let y = 0; y < height; y += 2)
    for (let x = 0; x < width; x += 2) {
      if (rects.some((r) => x >= r.x0 && x < r.x1 && y >= r.y0 && y < r.y1)) continue;
      all++;
      if (lum(data, (y * width + x) * 4) < 160) ink++;
    }
  return all ? ink / all : 0;
}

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
      const ink = inkShare(pixels, width, height, rects);
      const read = await worker.recognize(canvas.toBuffer("image/png"), {}, { blocks: true });
      const words = [];
      for (const block of read.data.blocks ?? [])
        for (const paragraph of block.paragraphs ?? [])
          for (const line of paragraph.lines ?? [])
            for (const w of line.words ?? []) {
              const text = String(w.text ?? "").trim();
              if (text) words.push({ text, conf: Math.round(Number(w.confidence) || 0), bbox: w.bbox });
            }

      // The page as the picture alone, the size the source page shows at (its turn applied).
      const pw = base.width;
      const ph = base.height;
      const outPage = out.addPage([pw, ph]);
      const image = await out.embedJpg(canvas.toBuffer("image/jpeg", jpegQuality));
      outPage.drawImage(image, { x: 0, y: 0, width: pw, height: ph });
      // The invisible layer: exactly the words read back, where they sit on the picture, so search and screen readers work.
      const layer = [];
      const key = outPage.node.newFontDictionary("F0", font.ref);
      for (const w of words) {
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
      drawn.push({ page: n, scale, width, height, rects, ink, confidence: Math.round(Number(read.data.confidence) || 0), words: words.map((w) => ({ text: w.text, conf: w.conf })), layer: layer.join(" ") });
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
