// Reads one PDF's text inside a worker thread, so a file built to unpack to gigabytes can be
// stopped (pdf.ts watches memory and time and ends the thread) without taking the site down.
// Plain JS on purpose: the thread loads this file as is, outside the Next build.
import fs from "node:fs";
import { parentPort, workerData } from "node:worker_threads";
// Node build: no browser, no DOM. In Node it detects `isNodeJS` and runs its parser in-process
// (this thread), so no `GlobalWorkerOptions.workerSrc` setup is needed.
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";

const { filePath, maxPages, maxPageChars, maxTotalChars } = workerData;

const data = new Uint8Array(fs.readFileSync(filePath));
const loadingTask = getDocument({ data, isEvalSupported: false, disableFontFace: true });
try {
  const doc = await loadingTask.promise;
  const page_count = doc.numPages;
  let capped = page_count > maxPages;
  const pagesToRead = Math.min(page_count, maxPages);
  const chunks = [];
  let total = 0;
  for (let pageNumber = 1; pageNumber <= pagesToRead; pageNumber++) {
    const page = await doc.getPage(pageNumber);
    try {
      const content = await page.getTextContent();
      // `hasEOL` marks a real line break in the content stream, enough to keep table rows on
      // their own line without rebuilding the layout.
      let text = "";
      for (const item of content.items) {
        if (!("str" in item)) continue; // TextMarkedContent has no `str`
        text += item.str;
        text += item.hasEOL ? "\n" : item.str && !item.str.endsWith(" ") ? " " : "";
        if (text.length > maxPageChars) break;
      }
      text = text.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
      if (text.length > maxPageChars) {
        text = text.slice(0, maxPageChars);
        capped = true;
      }
      chunks.push({ ordinal: pageNumber - 1, locator_type: "page", locator_value: `page ${pageNumber}`, text, char_count: text.length });
      total += text.length;
    } finally {
      page.cleanup();
    }
    if (total >= maxTotalChars && pageNumber < pagesToRead) {
      capped = true;
      break;
    }
  }
  parentPort.postMessage({ ok: true, chunks, page_count, capped });
} catch (err) {
  parentPort.postMessage({ ok: false, message: err instanceof Error ? err.message : String(err) });
} finally {
  await loadingTask.destroy();
}
