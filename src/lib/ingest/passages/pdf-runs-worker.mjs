// Reads one PDF's text runs, with position and font, inside a worker thread (parsing step 1).
// Same guard as ../text/pdf-worker.mjs: pdf.ts watches memory and time and ends the thread.
// Plain JS on purpose: the thread loads this file as is, outside the Next build.
import fs from "node:fs";
import { parentPort, workerData } from "node:worker_threads";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";

const { filePath, maxPages, maxPageChars, maxTotalChars } = workerData;

const BOLD = /bold|black|heavy|semibold|demibold|extrabold|ultrabold/i;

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
      const hasText = content.items.some((item) => "str" in item && item.str.trim());
      // Font names reach this side only once the page's operators are read. A page with no text
      // (a scan) skips that, so its images are never decoded here.
      if (hasText) await page.getOperatorList();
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
      pages.push({ page: pageNumber, width: x1 - x0, height: y1 - y0, bottom: y0, runs });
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
