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

const { input, output, boxes, keep, dpi, maxSide, maxPixels, jpegQuality, placeInk } = JSON.parse(process.argv[2]);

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

/** A dark run at least this long (pixels) is a rule line or a table border, not writing. */
const LINE = 60;
/** Ink is grouped in tiles this size (pixels); a tile with fewer ink pixels than `TILE_INK` is a speck. */
const TILE = 8;
const TILE_INK = 3;
/** Pixels a read word's box grows by on every side, so its own edges never count as unread. */
const WORD_PAD = 4;

/**
 * The places on a page that show ink no one has accounted for: dark pixels outside every black
 * box, every picture a person chose to keep and every word the engine read, less rule lines,
 * grouped into places. A place with at least `placeInk` ink pixels (about one small character)
 * is writing the engine did not read, so nothing proves what it says.
 */
function unreadPlaces(data, width, height, covered) {
  const n = width * height;
  const dark = new Uint8Array(n);
  for (let i = 0; i < n; i++) dark[i] = lum(data, i * 4) < 160 ? 1 : 0;
  const ruled = new Uint8Array(n);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; ) {
      if (!dark[y * width + x]) { x++; continue; }
      let e = x;
      while (e < width && dark[y * width + e]) e++;
      if (e - x >= LINE) for (let k = x; k < e; k++) ruled[y * width + k] = 1;
      x = e;
    }
  for (let x = 0; x < width; x++)
    for (let y = 0; y < height; ) {
      if (!dark[y * width + x]) { y++; continue; }
      let e = y;
      while (e < height && dark[e * width + x]) e++;
      if (e - y >= LINE) for (let k = y; k < e; k++) ruled[k * width + x] = 1;
      y = e;
    }
  const cover = new Uint8Array(n);
  for (const r of covered)
    for (let y = Math.max(0, r.y0); y < Math.min(height, r.y1); y++) cover.fill(1, y * width + Math.max(0, r.x0), y * width + Math.min(width, r.x1));
  const tw = Math.ceil(width / TILE);
  const th = Math.ceil(height / TILE);
  const tiles = new Uint16Array(tw * th);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      if (dark[i] && !ruled[i] && !cover[i]) tiles[Math.floor(y / TILE) * tw + Math.floor(x / TILE)]++;
    }
  const seen = new Uint8Array(tw * th);
  const places = [];
  for (let t = 0; t < tw * th; t++) {
    if (seen[t] || tiles[t] < TILE_INK) continue;
    const place = { x0: Infinity, y0: Infinity, x1: -1, y1: -1, ink: 0 };
    const stack = [t];
    seen[t] = 1;
    while (stack.length) {
      const c = stack.pop();
      const cx = c % tw;
      const cy = (c - cx) / tw;
      place.ink += tiles[c];
      place.x0 = Math.min(place.x0, cx * TILE);
      place.y0 = Math.min(place.y0, cy * TILE);
      place.x1 = Math.max(place.x1, Math.min(width, (cx + 1) * TILE));
      place.y1 = Math.max(place.y1, Math.min(height, (cy + 1) * TILE));
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          const nx = cx + dx;
          const ny = cy + dy;
          if (nx < 0 || ny < 0 || nx >= tw || ny >= th) continue;
          const k = ny * tw + nx;
          if (!seen[k] && tiles[k] >= TILE_INK) {
            seen[k] = 1;
            stack.push(k);
          }
        }
    }
    if (place.ink >= placeInk) places.push(place);
  }
  return places;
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

const wordRect = (w) => ({ x0: Math.floor(w.bbox.x0) - WORD_PAD, y0: Math.floor(w.bbox.y0) - WORD_PAD, x1: Math.ceil(w.bbox.x1) + WORD_PAD, y1: Math.ceil(w.bbox.y1) + WORD_PAD });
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
      const missed = unreadPlaces(pixels, width, height, [...rects, ...kept, ...words.map(wordRect)]);
      if (missed.length) {
        for (const p of missed) {
          const x0 = Math.max(0, p.x0 - PLACE_PAD);
          const y0 = Math.max(0, p.y0 - PLACE_PAD);
          const w = Math.min(width, p.x1 + PLACE_PAD) - x0;
          const h = Math.min(height, p.y1 + PLACE_PAD) - y0;
          const crop = createCanvas(w * PLACE_ZOOM, h * PLACE_ZOOM);
          const c = crop.getContext("2d");
          c.drawImage(canvas, x0, y0, w, h, 0, 0, w * PLACE_ZOOM, h * PLACE_ZOOM);
          words.push(...wordsOf(await worker.recognize(crop.toBuffer("image/png"), {}, { blocks: true }), x0, y0, PLACE_ZOOM));
        }
      }
      // What is still unread after that cannot be checked, so the page is refused (`redact.ts`).
      const unread = unreadPlaces(pixels, width, height, [...rects, ...kept, ...words.map(wordRect)]).length;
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
      drawn.push({ page: n, scale, width, height, rects, unread, confidence, words: words.map((w) => ({ text: w.text, conf: w.conf })), layer: layer.join(" ") });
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
