// Reads one PDF's text inside a worker thread, so a file built to unpack to gigabytes can be
// stopped (pdf.ts watches memory and time and ends the thread) without taking the site down.
// Plain JS on purpose: the thread loads this file as is, outside the Next build.
import { keysByItem, lostGlyphs, textOperators } from "./pdf-lost-glyphs.mjs";
import { readPdfInThread } from "./pdf-worker-guard.mjs";

// `maxImageSize: 1`: a page with lost letters reads its operators (below), and never needs its pictures decoded.
await readPdfInThread({ maxImageSize: 1, verbosity: 0 }, async (doc, { maxPages, maxPageChars, maxTotalChars }) => {
  const page_count = doc.numPages;
  let capped = page_count > maxPages;
  const pagesToRead = Math.min(page_count, maxPages);
  const chunks = [];
  let total = 0;
  for (let pageNumber = 1; pageNumber <= pagesToRead; pageNumber++) {
    const page = await doc.getPage(pageNumber);
    try {
      const content = await page.getTextContent();
      // D-311: which glyph drew each lost letter. Only a page that has one reads its operators.
      const lost = content.items.some((item) => "str" in item && item.str.includes("\uFFFD")) ? keysByItem(content.items, lostGlyphs(page, content.items, await textOperators(page))) : new Map();
      const glyphs = [];
      // `hasEOL` marks a real line break in the content stream, enough to keep table rows on
      // their own line without rebuilding the layout.
      let text = "";
      for (const [i, item] of content.items.entries()) {
        if (!("str" in item)) continue; // TextMarkedContent has no `str`
        text += item.str;
        if (lost.has(i)) glyphs.push(...lost.get(i));
        text += item.hasEOL ? "\n" : item.str && !item.str.endsWith(" ") ? " " : "";
        if (text.length > maxPageChars) break;
      }
      text = text.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
      if (text.length > maxPageChars) {
        text = text.slice(0, maxPageChars);
        capped = true;
      }
      chunks.push({ ordinal: pageNumber - 1, locator_type: "page", locator_value: `page ${pageNumber}`, text, char_count: text.length, ...(glyphs.length ? { glyphs } : {}) });
      total += text.length;
    } finally {
      page.cleanup();
    }
    if (total >= maxTotalChars && pageNumber < pagesToRead) {
      capped = true;
      break;
    }
  }
  return { chunks, page_count, capped };
});
