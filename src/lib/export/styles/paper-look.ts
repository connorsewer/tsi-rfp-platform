/**
 * D-653. How a TSI paragraph style looks on the "As in Word" paper, from the style catalog, so the
 * page and the Word file never differ. 10 pt draws at 13.5 px, as the paper's body text does. A
 * colour under 4.5 to 1 on white is deepened on screen only (D-261); the Word file keeps the
 * template's colour. With a document format (D-575) the paper uses its font, and its smallest size
 * raises smaller text, as the Word file does.
 */

import { DEFAULT_SIZE, STYLE_CATALOG } from "./catalog.generated";
import type { StyleDef } from "./style-template";

export interface PaperFormat {
  font: string | null;
  size_pt: number | null;
}

export interface PaperLook {
  fontFamily: string;
  fontSize: string;
  fontWeight: number;
  fontStyle: "normal" | "italic";
  color: string;
  lineHeight: number;
  marginTop: string;
  marginBottom: string;
  letterSpacing: string;
  textTransform: "none" | "uppercase";
  fontVariantCaps: "normal" | "small-caps";
}

export const PX_PER_PT = 1.35;
/** Poppins at single spacing, as the paper's body text sets it: 20 px of line for 13.5 px of text. */
const SINGLE_LINE = 20 / 13.5;
const PAPER_FONT = "var(--font-print), var(--font-sans)";

const WEIGHTS: Array<[RegExp, number]> = [
  [/black/i, 900],
  [/extrabold/i, 800],
  [/semibold/i, 600],
  [/medium/i, 500],
  [/light/i, 300],
];

/** A style's run with what it takes from the styles it is based on. */
function resolvedRun(def: StyleDef): StyleDef["run"] {
  const chain: StyleDef[] = [];
  for (let at: StyleDef | undefined = def; at && chain.length < 10; at = STYLE_CATALOG.find((s) => s.id === at!.basedOn)) chain.unshift(at);
  return Object.assign({}, ...chain.map((s) => s.run));
}

const channel = (hex: string, i: number) => Number.parseInt(hex.slice(i, i + 2), 16) / 255;
const linear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const luminance = (hex: string) => 0.2126 * linear(channel(hex, 0)) + 0.7152 * linear(channel(hex, 2)) + 0.0722 * linear(channel(hex, 4));
/** Contrast of a colour on white. */
export const onWhite = (hex: string) => 1.05 / (luminance(hex) + 0.05);

/** The colour, made darker in small steps until it reads at 4.5 to 1 on white. */
export function readable(hex: string): string {
  let rgb = [0, 2, 4].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));
  const out = () => rgb.map((c) => Math.round(c).toString(16).padStart(2, "0")).join("").toUpperCase();
  while (onWhite(out()) < 4.5) rgb = rgb.map((c) => c * 0.97);
  return `#${out()}`;
}

/** The dark theme's raised surface (globals.css --surface-raised), the lightest a word style sits on there. */
const DARK_SURFACE = "1C2027";
const contrast = (a: string, b: string) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

/**
 * D-653: a word style's colours. On the paper and in the light theme, the Style Template's colour,
 * deepened to 4.5 to 1 as the paper does (D-261); in the dark theme, the same colour made lighter
 * in small steps until it reads on the dark page. The Word file keeps the template's colour.
 */
export function wordStyleColours(word: string): { light: string; dark: string } {
  const raw = (templateColour(word) ?? "#000000").slice(1);
  let rgb = [0, 2, 4].map((i) => Number.parseInt(raw.slice(i, i + 2), 16));
  const hex = () => rgb.map((c) => Math.round(c).toString(16).padStart(2, "0")).join("").toUpperCase();
  while (contrast(hex(), DARK_SURFACE) < 4.5) rgb = rgb.map((c) => c + (255 - c) * 0.03);
  return { light: readable(raw), dark: `#${hex()}` };
}

/** The template's own colour of a TSI paragraph style, as "#RRGGBB", before any deepening; null when it has none. */
export function templateColour(word: string): string | null {
  const def = STYLE_CATALOG.find((s) => s.id === word);
  const c = def && resolvedRun(def).color;
  return c && /^[0-9A-F]{6}$/i.test(c) ? `#${c.toUpperCase()}` : null;
}

/** The paper look of a TSI paragraph style, by its Word id; null for an id the catalog does not have. */
export function paperLook(word: string, format: PaperFormat = { font: null, size_pt: null }): PaperLook | null {
  const def = STYLE_CATALOG.find((s) => s.id === word);
  if (!def) return null;
  const run = resolvedRun(def);
  const pt = Math.max((run.size ?? DEFAULT_SIZE) / 2, format.size_pt ?? 0);
  const px = (twips: number | undefined) => `${Math.round((((twips ?? 0) / 20) * PX_PER_PT) * 10) / 10}px`;
  return {
    fontFamily: format.font ? `"${format.font}", var(--font-sans)` : PAPER_FONT,
    fontSize: `${Math.round(pt * PX_PER_PT * 10) / 10}px`,
    fontWeight: WEIGHTS.find(([re]) => re.test(run.font ?? ""))?.[1] ?? (run.bold ? 700 : 400),
    fontStyle: run.italic ? "italic" : "normal",
    color: readable(run.color && /^[0-9A-F]{6}$/i.test(run.color) ? run.color : "000000"),
    lineHeight: Math.round(SINGLE_LINE * ((def.paragraph.lineRule ?? "auto") === "auto" ? (def.paragraph.line ?? 240) / 240 : 1) * 100) / 100,
    marginTop: px(def.paragraph.before),
    marginBottom: px(def.paragraph.after),
    letterSpacing: px(run.tracking),
    textTransform: run.caps ? "uppercase" : "none",
    fontVariantCaps: run.smallCaps ? "small-caps" : "normal",
  };
}

/** The same look as an inline style attribute, for the editor's paragraphs. */
export function lookCss(look: PaperLook): string {
  return Object.entries(look)
    .map(([k, v]) => `${k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}: ${v}`)
    .join("; ");
}
