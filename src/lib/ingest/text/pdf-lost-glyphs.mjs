// D-311. Which glyph drew each U+FFFD on a page. A font whose ToUnicode maps a ligature to U+FFFD (Calibri's
// "ti", "ft" and "tti" from Word's PDFMaker) loses the letters, but the glyph's own number in the font is kept:
// the page's operators carry it as `originalCharCode`. The k-th U+FFFD in the page's text is the k-th one the
// operators draw, so each gap gets a key, "<font>#<code>", that `lost-letters.ts` turns back into its letters.
// Plain JS on purpose: the PDF threads load this file as is, outside the Next build.
import { AnnotationMode, OPS } from "pdfjs-dist/legacy/build/pdf.mjs";

const LOST = "�";
const SHOW_TEXT = new Set([OPS.showText, OPS.showSpacedText, OPS.nextLineShowText, OPS.nextLineSetSpacingShowText]);
const countLost = (s) => {
  let n = 0;
  for (const c of s) if (c === LOST) n++;
  return n;
};

/** The font's own name, without its subset prefix ("Calibri"). */
export function fontName(page, loaded) {
  try {
    return String(page.commonObjs.get(loaded)?.name ?? loaded).replace(/^[A-Z]{6}\+/, "");
  } catch {
    return String(loaded);
  }
}

/**
 * The key of each U+FFFD in the page's text items, in order, or null when the page has none or the operators
 * draw a different number of them than the text holds (then nothing is matched and the word list decides).
 */
export function lostGlyphs(page, items, ops) {
  const want = items.reduce((n, item) => n + ("str" in item ? countLost(item.str) : 0), 0);
  if (!want) return null;
  const keys = [];
  let font = "";
  // A saved state, or a form drawn inside the page, takes its font back with it when it ends.
  const stack = [];
  for (let k = 0; k < ops.fnArray.length; k++) {
    const op = ops.fnArray[k];
    const args = ops.argsArray[k];
    if (op === OPS.save || op === OPS.paintFormXObjectBegin) stack.push(font);
    else if (op === OPS.restore || op === OPS.paintFormXObjectEnd) font = stack.pop() ?? font;
    else if (op === OPS.setFont) font = fontName(page, args[0]);
    else if (SHOW_TEXT.has(op) && Array.isArray(args?.[0])) {
      for (const g of args[0]) if (g && typeof g === "object" && g.unicode === LOST) keys.push(`${font}#${g.originalCharCode}`);
    }
  }
  return keys.length === want ? keys : null;
}

/** The page's operators without its form fields and notes, which its text leaves out too: what `lostGlyphs` counts against. */
export const textOperators = (page) => page.getOperatorList({ annotationMode: AnnotationMode.DISABLE });

/** Hands each text item's gaps their keys, in order: `out[i]` for item i, or absent when it has none. */
export function keysByItem(items, keys) {
  const out = new Map();
  if (!keys) return out;
  let at = 0;
  items.forEach((item, i) => {
    if (!("str" in item)) return;
    const n = countLost(item.str);
    if (n) out.set(i, keys.slice(at, at + n));
    at += n;
  });
  return out;
}
