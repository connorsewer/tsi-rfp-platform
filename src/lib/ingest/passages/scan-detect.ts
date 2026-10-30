import { countChars } from "./types";

/**
 * Which pages of a PDF are scans. Decided per page from what the PDF worker saw
 * (`pdf-runs-worker.mjs`): the characters on it, the pictures drawn on it, how its text is
 * drawn. Pure, so the rules are tested without a file.
 */

/** What the worker reports for one page, beside its text runs. */
export interface PageSignals {
  /** Text-showing operators on the page, and how many of them draw in render mode 3 (invisible). */
  text_ops: number;
  invisible_ops: number;
  /** Pictures drawn on the page, and the share of the page they cover (0 to 1, summed). */
  images: number;
  image_cover: number;
  /** D-351: each small upright picture's box in user space ([x0, y0, x1, y1]), at most 36 points a side. */
  pictures?: Array<[number, number, number, number]>;
}

export const SCAN_RULES = {
  /** A page with fewer characters than this and a big picture is a stamp over a scan (a Bates number, "Page 3 of 20"). */
  stampChars: 40,
  stampCover: 0.5,
  /** Characters outside letters, digits, punctuation and whitespace (replacement, private use, control) over this share make a text layer gibberish. */
  gibberishShare: 0.3,
  /** Fewer characters than this say nothing about a layer. */
  gibberishMinChars: 20,
  /** Share of text operators in render mode 3 that makes the layer invisible, laid over a picture of the page. */
  invisibleShare: 0.9,
} as const;

/** Fonts a scanner or OCR program writes its hidden layer in. Narrow on purpose: a false alarm costs a person a confirm. */
const OCR_FONT = /glyphless|abbyy|omnipage|readiris|scansoft|tesseract/i;

export type PageKind =
  /** Real text, drawn to be read. */
  | "text"
  /** No text and a picture: a scan. */
  | "image_only"
  /** A text layer that isn't words (a font with no Unicode map). Its text is not trusted. */
  | "gibberish"
  /** A stamp or page number over a scan: the stamp stays, the picture is read. */
  | "stamped"
  /** A scan that already has an OCR layer (invisible text or an OCR font): the layer stays the words, marked as read from a scan. */
  | "layer_scan"
  /** Nothing drawn that carries words. */
  | "blank";

/** The kinds that need the picture read. */
export const NEEDS_SCAN_READ: readonly PageKind[] = ["image_only", "gibberish", "stamped"];

/** The share of a page's characters that aren't letters, digits, punctuation or whitespace. */
export function badShare(text: string): number {
  const all = text.replace(/\s+/g, "");
  if (!all.length) return 0;
  const bad = [...all].filter((c) => !/[\p{L}\p{N}\p{P}\p{S}\p{M}]/u.test(c) || c === "�" || /\p{Co}/u.test(c)).length;
  return bad / all.length;
}

export function classifyPage(signals: PageSignals | undefined, runs: Array<{ str: string; font: string }>): PageKind {
  const text = runs.map((r) => r.str).join(" ");
  const chars = countChars(text);
  const s: PageSignals = signals ?? { text_ops: 0, invisible_ops: 0, images: 0, image_cover: 0 };
  if (chars === 0) return s.images > 0 ? "image_only" : "blank";
  if (chars < SCAN_RULES.stampChars && s.image_cover >= SCAN_RULES.stampCover) return "stamped";
  if (chars >= SCAN_RULES.gibberishMinChars && badShare(text) > SCAN_RULES.gibberishShare) return "gibberish";
  const hidden = s.text_ops > 0 && s.invisible_ops / s.text_ops >= SCAN_RULES.invisibleShare;
  if (hidden || runs.some((r) => OCR_FONT.test(r.font))) return "layer_scan";
  return "text";
}
