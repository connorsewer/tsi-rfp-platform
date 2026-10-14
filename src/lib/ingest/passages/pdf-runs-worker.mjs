// Reads one PDF's text runs, with position and font, inside a worker thread (parsing step 1).
// Same guard as ../text/pdf-worker.mjs: pdf.ts watches memory and time and ends the thread.
// Plain JS on purpose: the thread loads this file as is, outside the Next build.
import fs from "node:fs";
import { parentPort, workerData } from "node:worker_threads";
import { getDocument, OPS } from "pdfjs-dist/legacy/build/pdf.mjs";

const { filePath, maxPages, maxPageChars, maxTotalChars } = workerData;

const BOLD = /bold|black|heavy|semibold|demibold|extrabold|ultrabold/i;

const SHOW_TEXT = new Set([OPS.showText, OPS.showSpacedText, OPS.nextLineShowText, OPS.nextLineSetSpacingShowText]);
const PAINT_IMAGE = new Set([OPS.paintImageXObject, OPS.paintInlineImageXObject, OPS.paintImageMaskXObject, OPS.paintJpegXObject, OPS.paintImageXObjectRepeat, OPS.paintImageMaskXObjectRepeat].filter((op) => op !== undefined));
const multiply = (m, n) => [
  m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1],
  m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5],
];

// What the page's operators say about scans (parsing step 4): how many text-showing operators draw
// invisibly (render mode 3, an OCR layer laid over a picture), and how much of the page its pictures cover.
function signalsOf(ops, pageArea) {
  let mode = 0;
  let text_ops = 0;
  let invisible_ops = 0;
  let images = 0;
  let cover = 0;
  let ctm = [1, 0, 0, 1, 0, 0];
  const stack = [];
  const paintedImage = (area) => {
    images++;
    cover += area / pageArea;
  };
  for (let k = 0; k < ops.fnArray.length; k++) {
    const op = ops.fnArray[k];
    const args = ops.argsArray[k];
    // `maxImageSize: 1` drops a picture's paint from the operators and leaves the transform that placed it:
    // a transform with nothing painted before the next restore (or the end) is a picture that was there.
    if (op === OPS.save) stack.push(ctm);
    else if (op === OPS.restore) ctm = stack.pop() ?? ctm;
    else if (op === OPS.transform) {
      ctm = multiply(ctm, args);
      if (k + 1 === ops.fnArray.length || ops.fnArray[k + 1] === OPS.restore) paintedImage(Math.abs(ctm[0] * ctm[3] - ctm[1] * ctm[2]));
    }
    else if (op === OPS.paintFormXObjectBegin) {
      stack.push(ctm);
      if (Array.isArray(args?.[0])) ctm = multiply(ctm, args[0]);
    } else if (op === OPS.paintFormXObjectEnd) ctm = stack.pop() ?? ctm;
    else if (op === OPS.setTextRenderingMode) mode = args[0];
    else if (SHOW_TEXT.has(op)) {
      text_ops++;
      if (mode === 3) invisible_ops++;
    } else if (PAINT_IMAGE.has(op)) paintedImage(Math.abs(ctm[0] * ctm[3] - ctm[1] * ctm[2]));
  }
  return { text_ops, invisible_ops, images, image_cover: Math.min(cover, 1) };
}

const data = new Uint8Array(fs.readFileSync(filePath));
// Font names arrive with the page operators; `maxImageSize: 1` keeps pdf.js from decoding the page images
// that come with them, which this reader never needs (a scanned 20 MB file would otherwise unpack here).
const loadingTask = getDocument({ data, isEvalSupported: false, disableFontFace: true, maxImageSize: 1, verbosity: 0 });
try {
  const doc = await loadingTask.promise;
  const page_count = doc.numPages;
  let capped = page_count > maxPages;
  const pagesToRead = Math.min(page_count, maxPages);
  const pages = [];
  let total = 0;
  for (let pageNumber = 1; pageNumber <= pagesToRead; pageNumber++) {
    const page = await doc.getPage(pageNumber);
    try {
      const [x0, y0, x1, y1] = page.view;
      const content = await page.getTextContent();
            // Font names reach this side only once the page's operators are read. `maxImageSize: 1` keeps
      // the images in them from being decoded, so a scan's operators are cheap to read too.
      const ops = await page.getOperatorList();
      const signals = signalsOf(ops, Math.max((x1 - x0) * (y1 - y0), 1));
      const fonts = new Map();
      const fontOf = (name) => {
        if (!fonts.has(name)) {
          let real = name;
          let bold = false;
          try {
            const f = page.commonObjs.get(name);
            real = String(f?.name ?? name).replace(/^[A-Z]{6}\+/, "");
            bold = Boolean(f?.bold || f?.black) || BOLD.test(real);
          } catch {
            // Not loaded: keep the internal name and read it as regular.
          }
          fonts.set(name, { font: real, bold });
        }
        return fonts.get(name);
      };
      const runs = [];
      let chars = 0;
      content.items.forEach((item, i) => {
        if (!("str" in item)) return;
        if (chars > maxPageChars) return;
        const [a, b, c, d, e, f] = item.transform;
        const { font, bold } = fontOf(item.fontName);
        runs.push({
          i,
          str: item.str,
          font,
          bold,
          size: Math.max(Math.hypot(c, d), 1),
          x: e,
          y: f,
          w: item.width,
          upright: Math.abs(b) < 1e-3 && Math.abs(c) < 1e-3 && a > 0 && d > 0,
        });
        chars += item.str.length;
      });
      if (chars > maxPageChars) capped = true;
      pages.push({ page: pageNumber, width: x1 - x0, height: y1 - y0, bottom: y0, runs, signals });
      total += chars;
    } finally {
      page.cleanup();
    }
    if (total >= maxTotalChars && pageNumber < pagesToRead) {
      capped = true;
      break;
    }
  }
  parentPort.postMessage({ ok: true, pages, page_count, capped });
} catch (err) {
  parentPort.postMessage({ ok: false, message: err instanceof Error ? err.message : String(err) });
} finally {
  await loadingTask.destroy();
}
