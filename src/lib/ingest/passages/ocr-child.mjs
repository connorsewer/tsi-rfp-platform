// Reads the words off scanned PDF pages, in a child process of its own.
// `ocr.ts` starts it, listens to what it sends and ends it: on a page that takes too long, on
// memory over the limit, or when the file is done. Plain JS on purpose: the child loads this file
// as is, outside the Next build.
//
// Nothing here reaches the network (see `ocr-engine.mjs`).
import fs from "node:fs";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { createCanvas } from "@napi-rs/canvas";
import { regionCrop } from "./region-crop.mjs";
import { pageScale, startOcrWorker } from "./ocr-engine.mjs";

const { filePath, pages, dpi, maxSide, maxPixels, regions } = JSON.parse(process.argv[2]);

// D-351: with `regions`, only those boxes of each page are read (a heading's number drawn as a small picture),
// each cut out with a margin and enlarged, as one word.
const REGION_SCALE = 400 / 72;
async function readRegions(page, boxes) {
  // Each box is drawn on its own, on a canvas the size of the box: a large sheet is never drawn whole (D-351).
  const viewport = page.getViewport({ scale: REGION_SCALE });
  const words = [];
  let line = 0;
  for (const box of boxes) {
    line++;
    const crop = regionCrop(viewport, box, maxPixels);
    if (!crop) continue;
    const view = page.getViewport({ scale: REGION_SCALE, offsetX: -crop.left, offsetY: -crop.top });
    const canvas = createCanvas(crop.width, crop.height);
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "white";
    ctx.fillRect(0, 0, crop.width, crop.height);
    await page.render({ canvasContext: ctx, viewport: view, canvas }).promise;
    const r = await worker.recognize(canvas.toBuffer("image/png"), {}, { blocks: true });
    for (const block of r.data.blocks ?? [])
      for (const paragraph of block.paragraphs ?? [])
        for (const l of paragraph.lines ?? [])
          for (const w of l.words ?? []) {
            const text = String(w.text ?? "").trim();
            if (!text) continue;
            const [px, py] = view.convertToPdfPoint(w.bbox.x0, w.bbox.y1);
            const [qx, qy] = view.convertToPdfPoint(w.bbox.x1, w.bbox.y0);
            words.push({ text, conf: Math.round(Number(w.confidence) || 0), x0: Math.min(px, qx), x1: Math.max(px, qx), y0: Math.min(py, qy), y1: Math.max(py, qy), line, line_base: Math.min(py, qy), line_size: box[3] - box[1] });
          }
  }
  return words;
}

// Resolves once the message has gone: the child exits right after its last one, which would otherwise be lost.
const send = (m) => new Promise((resolve) => (process.send ? process.send(m, () => resolve()) : resolve()));
const rssMb = () => Math.round(process.memoryUsage().rss / (1024 * 1024));
const beat = setInterval(() => send({ type: "rss", mb: rssMb() }), 500);

let worker = null;
let loadingTask = null;
try {
  loadingTask = getDocument({ data: new Uint8Array(fs.readFileSync(filePath)), isEvalSupported: false, disableFontFace: true, verbosity: 0 });
  const doc = await loadingTask.promise;
  worker = await startOcrWorker();
  if (regions) await worker.setParameters({ tessedit_pageseg_mode: "7" });
  for (const pageNumber of pages) {
    const page = await doc.getPage(pageNumber);
    try {
      if (regions) {
        const words = await readRegions(page, regions[pageNumber] ?? []);
        await send({ type: "page", page: pageNumber, words, confidence: words.length ? Math.round(words.reduce((n, w) => n + w.conf, 0) / words.length) : 0, px: [0, 0], mb: rssMb() });
        continue;
      }
      const base = page.getViewport({ scale: 1 });
      const scale = pageScale(base, { dpi, maxSide, maxPixels });
      const viewport = page.getViewport({ scale });
      const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "white";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx, viewport, canvas }).promise;
      const png = canvas.toBuffer("image/png");
      const r = await worker.recognize(png, {}, { blocks: true });
      const words = [];
      let line = 0;
      for (const block of r.data.blocks ?? []) {
        for (const paragraph of block.paragraphs ?? []) {
          for (const l of paragraph.lines ?? []) {
            line++;
            // The line's own baseline and the engine's row height give every word of it one y and one size.
            const b = l.baseline;
            const base_px = b ? (Number(b.y0) + Number(b.y1)) / 2 : l.bbox.y1;
            const base_y = viewport.convertToPdfPoint(l.bbox.x0, base_px)[1];
            const size = Math.max((Number(l.rowAttributes?.rowHeight) || l.bbox.y1 - l.bbox.y0) / scale, 1);
            for (const w of l.words ?? []) {
              const text = String(w.text ?? "").trim();
              if (!text) continue;
              // Pixel boxes back to PDF user space (y up), so the page's own geometry holds whatever its rotation.
              const [ax, ay] = viewport.convertToPdfPoint(w.bbox.x0, w.bbox.y1);
              const [bx, by] = viewport.convertToPdfPoint(w.bbox.x1, w.bbox.y0);
              words.push({
                text,
                conf: Math.round(Number(w.confidence) || 0),
                x0: Math.min(ax, bx),
                x1: Math.max(ax, bx),
                y0: Math.min(ay, by),
                y1: Math.max(ay, by),
                line,
                line_base: base_y,
                line_size: size,
              });
            }
          }
        }
      }
      await send({ type: "page", page: pageNumber, words, confidence: Math.round(Number(r.data.confidence) || 0), px: [canvas.width, canvas.height], mb: rssMb() });
    } finally {
      page.cleanup();
    }
  }
  await send({ type: "done" });
} catch (err) {
  await send({ type: "error", message: err instanceof Error ? err.message : String(err) });
} finally {
  clearInterval(beat);
  // The engine is ended after every file, never kept warm.
  await worker?.terminate().catch(() => {});
  await loadingTask?.destroy().catch(() => {});
  process.exit(0);
}
