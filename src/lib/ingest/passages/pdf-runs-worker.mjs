// Reads one PDF's text runs, with position and font, inside a worker thread.
// Same guard as ../text/pdf-worker.mjs (`pdf-worker-guard.mjs`): pdf.ts watches memory and time and ends the thread.
// Plain JS on purpose: the thread loads this file as is, outside the Next build.
import { OPS } from "pdfjs-dist/legacy/build/pdf.mjs";
import { readPdfInThread } from "../text/pdf-worker-guard.mjs";
import { keysByItem, lostGlyphs, textOperators } from "../text/pdf-lost-glyphs.mjs";

const BOLD = /bold|black|heavy|semibold|demibold|extrabold|ultrabold/i;

// Calibri's "ti", "tf" and "tt" ligatures as "Microsoft: Print To PDF" maps them: to letters that look alike
// ("documentaƟon", "plaƞorm", "seƩlement"), which no search finds. Only inside a word, so a real Ɵ stays.
const LIGATURE_LOOKALIKES = { "\u019f": "ti", "\u019e": "tf", "\u01a9": "tt" };
const LOOKALIKE = /(?<=\p{L})[\u019f\u019e\u01a9]|[\u019f\u019e\u01a9](?=\p{Ll})/gu;
export const unligature = (s) => s.replace(LOOKALIKE, (c) => LIGATURE_LOOKALIKES[c]);

// What the embedded font file says about its own weight. "Microsoft: Print To PDF" renames every font
// "CIDFont+F5" and sets no bold flag, so the name hides a bold heading; the file's OS/2 weight (600 and up)
// or its head table's bold bit still tells. `fontExtraProperties` keeps the bytes for this.
function boldInFile(data) {
  if (!data || data.length < 12) return false;
  try {
    const v = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const tables = v.getUint16(4);
    for (let k = 0; k < tables && 28 + 16 * k <= data.length; k++) {
      const at = 12 + 16 * k;
      const tag = String.fromCharCode(data[at], data[at + 1], data[at + 2], data[at + 3]);
      const off = v.getUint32(at + 8);
      if (tag === "OS/2" && off + 6 <= data.length && v.getUint16(off + 4) >= 600) return true;
      if (tag === "head" && off + 46 <= data.length && (v.getUint16(off + 44) & 1) === 1) return true;
    }
  } catch {
    // Not a font file this can read: the name decides.
  }
  return false;
}

const SHOW_TEXT = new Set([OPS.showText, OPS.showSpacedText, OPS.nextLineShowText, OPS.nextLineSetSpacingShowText]);
const PAINT_IMAGE = new Set([OPS.paintImageXObject, OPS.paintInlineImageXObject, OPS.paintImageMaskXObject, OPS.paintJpegXObject, OPS.paintImageXObjectRepeat, OPS.paintImageMaskXObjectRepeat].filter((op) => op !== undefined));
const multiply = (m, n) => [
  m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1],
  m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5],
];

// The largest side, in points, of a picture that could be a list number or bullet drawn as a picture.
const SMALL_PICTURE = 36;

// What the page's operators say about scans: how many text-showing operators draw
// invisibly (render mode 3, an OCR layer laid over a picture), and how much of the page its pictures cover.
function signalsOf(ops, pageArea) {
  let mode = 0;
  let text_ops = 0;
  let invisible_ops = 0;
  let images = 0;
  let cover = 0;
  let ctm = [1, 0, 0, 1, 0, 0];
  const stack = [];
  // D-351: small upright pictures, where a heading's number can be drawn as a picture instead of text.
  const pictures = [];
  const paintedImage = (area) => {
    images++;
    cover += area / pageArea;
    const [a, b, c, d, e, f] = ctm;
    if (Math.abs(b) < 1e-3 && Math.abs(c) < 1e-3 && a > 2 && Math.abs(d) > 2 && a <= SMALL_PICTURE && Math.abs(d) <= SMALL_PICTURE && pictures.length < 400) {
      const y0 = Math.min(f, f + d);
      pictures.push([e, y0, e + a, y0 + Math.abs(d)].map((n) => Math.round(n * 10) / 10));
    }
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
  return { text_ops, invisible_ops, images, image_cover: Math.min(cover, 1), ...(pictures.length ? { pictures } : {}) };
}

// Font names arrive with the page operators; `maxImageSize: 1` keeps pdf.js from decoding the page images
// that come with them, which this reader never needs (a scanned 20 MB file would otherwise unpack here).
await readPdfInThread({ maxImageSize: 1, verbosity: 0, fontExtraProperties: true }, async (doc, { maxPages, maxPageChars, maxTotalChars }) => {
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
            bold = Boolean(f?.bold || f?.black) || BOLD.test(real) || boldInFile(f?.data);
          } catch {
            // Not loaded: keep the internal name and read it as regular.
          }
          fonts.set(name, { font: real, bold });
        }
        return fonts.get(name);
      };
      // D-311: which glyph drew each lost letter, so its letters can be read from the file's other words.
      // A form field drawn with a gap is in the operators but not the text: then the page's own operators are read again without them.
      let keys = lostGlyphs(page, content.items, ops);
      if (!keys && content.items.some((item) => "str" in item && item.str.includes("\uFFFD"))) keys = lostGlyphs(page, content.items, await textOperators(page));
      const lost = keysByItem(content.items, keys);
      const runs = [];
      let chars = 0;
      content.items.forEach((item, i) => {
        if (!("str" in item)) return;
        if (chars > maxPageChars) return;
        const [a, b, c, d, e, f] = item.transform;
        const { font, bold } = fontOf(item.fontName);
        runs.push({
          i,
          str: unligature(item.str),
          font,
          bold,
          size: Math.max(Math.hypot(c, d), 1),
          x: e,
          y: f,
          w: item.width,
          upright: Math.abs(b) < 1e-3 && Math.abs(c) < 1e-3 && a > 0 && d > 0,
          ...(lost.has(i) ? { glyphs: lost.get(i) } : {}),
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
  return { pages, page_count, capped };
});
