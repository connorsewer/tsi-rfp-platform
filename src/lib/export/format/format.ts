import { z } from "zod";

/**
 * D-575. A response document's format: the font, smallest text size, line spacing and margins that
 * an RFP may set for what is submitted, such as one named font at a smallest size. One value, set on the RFP and taken by each document unless
 * that document overrides it. It shapes the Word file only; the app keeps its own font.
 */

/**
 * The fonts a format may name: those Word ships on both Windows and Mac, so the file reads the same
 * on the buyer's computer. A Word file names its font and Word draws it, so nothing is embedded.
 * Helvetica is offered because RFPs name it; Windows shows Arial in its place. Adding a font is one line.
 */
export const FORMAT_FONTS = [
  "Arial",
  "Calibri",
  "Verdana",
  "Tahoma",
  "Trebuchet MS",
  "Century Gothic",
  "Helvetica",
  "Times New Roman",
  "Cambria",
  "Georgia",
  "Garamond",
  "Book Antiqua",
  "Palatino Linotype",
  "Courier New",
] as const;
export type FormatFont = (typeof FORMAT_FONTS)[number];

/** Which text the smallest size reaches: every word, or all but headers and footers, which keep their standard size (body_text, the default). */
export const SIZE_SCOPES = ["all_text", "body_text"] as const;
export type SizeScope = (typeof SIZE_SCOPES)[number];

export const MIN_SIZE_PT = 8;
export const MAX_SIZE_PT = 16;

const margin = z.number().min(0.25).max(2.5);

export const DOCUMENT_FORMAT = z
  .object({
    /** null keeps the template's fonts. */
    font: z.enum(FORMAT_FONTS).nullable(),
    /** The smallest text size in points; larger text (headings) stays larger. null keeps the template's sizes. */
    size_pt: z.number().min(MIN_SIZE_PT).max(MAX_SIZE_PT).multipleOf(0.5).nullable(),
    size_scope: z.enum(SIZE_SCOPES),
    /** Lines of body text: 1 is single, 1.5, 2 is double. null keeps the template's spacing. */
    line_spacing: z.number().min(1).max(3).multipleOf(0.05).nullable(),
    /** Page margins in inches, on every page but the cover. null keeps the template's margins. */
    margins_in: z.object({ top: margin, right: margin, bottom: margin, left: margin }).nullable(),
  })
  .strict();
export type DocumentFormat = z.infer<typeof DOCUMENT_FORMAT>;

/** The format when nothing is set: the brand templates as they are. */
export const TEMPLATE_FORMAT: DocumentFormat = { font: null, size_pt: null, size_scope: "body_text", line_spacing: null, margins_in: null };

/** True when the format changes nothing, so the file prints exactly as the template has it. */
export const isTemplateFormat = (f: DocumentFormat): boolean => f.font === null && f.size_pt === null && f.line_spacing === null && f.margins_in === null;

/** True when two formats print the same, field by field, whatever order their keys were written in. */
export function sameFormat(a: DocumentFormat, b: DocumentFormat): boolean {
  const m = (f: DocumentFormat) => (f.margins_in ? [f.margins_in.top, f.margins_in.right, f.margins_in.bottom, f.margins_in.left].join(",") : null);
  return a.font === b.font && a.size_pt === b.size_pt && a.size_scope === b.size_scope && a.line_spacing === b.line_spacing && m(a) === m(b);
}

/** A stored or typed value, kept to what is allowed; anything else reads as the template's format. */
export function cleanFormat(raw: unknown): DocumentFormat {
  const r = DOCUMENT_FORMAT.safeParse(raw);
  return r.success ? r.data : TEMPLATE_FORMAT;
}

/** One line for people and Ask: "Arial, at least 12 pt". */
export function formatLine(f: DocumentFormat): string {
  if (isTemplateFormat(f)) return "As the template has it";
  const parts: string[] = [];
  if (f.font) parts.push(f.font);
  if (f.size_pt !== null) parts.push(`at least ${f.size_pt} pt${f.size_scope === "all_text" ? " everywhere, headers and footers too" : ""}`);
  if (f.line_spacing !== null) parts.push(f.line_spacing === 1 ? "single spaced" : f.line_spacing === 2 ? "double spaced" : `${f.line_spacing} line spacing`);
  if (f.margins_in) {
    const m = f.margins_in;
    parts.push(m.top === m.right && m.right === m.bottom && m.bottom === m.left ? `${m.top} in margins` : `margins ${m.top}, ${m.right}, ${m.bottom}, ${m.left} in`);
  }
  return parts.join(", ");
}
