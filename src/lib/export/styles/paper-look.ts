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
 * deepened to 4.5 to 1 as the paper does (D-261). In the dark theme, the same hue and saturation, made
 * lighter until it reads on the dark page as it reads on white (from 4.5 to 9.5 to 1), so Dark blue
 * stays near the text colour and Light blue stays the brighter one. The Word file keeps the template's colour.
 */
export function wordStyleColours(word: string): { light: string; dark: string } {
  const raw = (templateColour(word) ?? "#000000").slice(1);
  const light = readable(raw);
  const goal = Math.min(Math.max(onWhite(light.slice(1)), 4.5), 9.5);
  const [h, sat, l0] = hsl(raw);
  let l = l0;
  while (contrast(fromHsl(h, sat, l), DARK_SURFACE) < goal && l < 1) l = Math.min(1, l + 0.005);
  return { light, dark: `#${fromHsl(h, sat, l)}` };
}

function hsl(hex: string): [number, number, number] {
  const [r, g, b] = [0, 2, 4].map((i) => Number.parseInt(hex.slice(i, i + 2), 16) / 255);
  const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2, d = max - min;
  if (d === 0) return [0, 0, l];
  const s = d / (1 - Math.abs(2 * l - 1));
  const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [(h * 60 + 360) % 360, s, l];
}

function fromHsl(h: number, s: number, l: number): string {
  const c = (1 - Math.abs(2 * l - 1)) * s, x = c * (1 - Math.abs(((h / 60) % 2) - 1)), m = l - c / 2;
  const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  return [r, g, b].map((v) => Math.round((v + m) * 255).toString(16).padStart(2, "0")).join("").toUpperCase();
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
