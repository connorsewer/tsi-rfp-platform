import JSZip from "jszip";
import { isTemplateFormat, type DocumentFormat } from "./format";

/**
 * D-575. Puts a document format on a finished Word package. It runs on the filled file, after the
 * template and the answers are in, so the brand templates and the fill stay as they are.
 *
 * It changes run and paragraph properties only: no run is split or merged, and no content control,
 * tag or text changes, so an edited copy uploads back the same (`readTaggedDocx`).
 *
 * - Font: every text font (`w:rFonts`) and the theme's heading and body fonts. Theme font links on a
 *   run override its named font, so they are removed. Bullet glyphs keep their symbol fonts.
 * - Size: text smaller than the format's size is raised to it, `w:szCs` with `w:sz`. Larger text,
 *   such as headings, stays larger. Spacer runs under 4 pt are layout, not text, and stay. With
 *   `body_text`, headers and footers keep their standard size; tables and notes are body.
 * - Line spacing: body paragraphs whose spacing is proportional ("auto"); headings and exact
 *   spacing are layout and stay.
 * - Margins: every section but the cover, when the file has one.
 */

/** Fonts that draw symbols, not letters: a bullet, a tick box. Changing them turns the glyph into a box. */
const GLYPH_FONTS = new Set(["symbol", "wingdings", "wingdings 2", "wingdings 3", "webdings", "ms gothic", "segoe ui symbol"]);

/** Poppins's weights are font names in the templates; in another font they are bold or regular. */
const BOLD_WEIGHT = /^poppins\s+(semibold|semi bold|bold|extrabold|extra bold|black)$/i;
const HEAVY_WEIGHT = /^poppins\s+(extrabold|extra bold|black)$/i;
/** A font's own heavy face, where Word ships one on Windows and Mac: Poppins Black becomes Arial Black under Arial. */
const HEAVY_FACE: Partial<Record<string, string>> = { Arial: "Arial Black" };

/** Half-points under this are spacers (the templates' 1 pt rows), not text. */
const SPACER_HALF_POINTS = 8;

/** Header and footer styles, which a body-only size leaves at their standard size. */
const FURNITURE_STYLES = /^(Header|Footer|HeaderChar|FooterChar|TSIHeader|TSIFooter|TSIPageNumber|PageNumber)$/;

/** Paragraph styles that keep their own line spacing. */
const OWN_SPACING_STYLES = /^(Heading\d|Title|Subtitle|TOC\d*|TOCHeading)$/i;

export type FormatOptions = {
  /** The first section is a cover whose margins are its design (the proposal's covers). */
  coverSection: boolean;
};

type PartKind = "document" | "styles" | "numbering" | "furniture" | "theme";

export function partKind(name: string): PartKind | null {
  if (/^word\/theme\/theme\d*\.xml$/.test(name)) return "theme";
  const m = /^word\/([^/]+)\.xml$/.exec(name);
  if (!m) return null;
  if (m[1] === "document") return "document";
  if (m[1] === "styles") return "styles";
  if (m[1] === "numbering") return "numbering";
  if (/^(header|footer)\d*$/.test(m[1])) return "furniture";
  if (/^(footnotes|endnotes)$/.test(m[1])) return "document";
  return null;
}

const attr = (tag: string, name: string): string | null => new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1] ?? null;
const withAttr = (tag: string, name: string, value: string): string =>
  new RegExp(`\\s${name}="[^"]*"`).test(tag) ? tag.replace(new RegExp(`\\s${name}="[^"]*"`), ` ${name}="${value}"`) : tag.replace(/\s*(\/?>)$/, ` ${name}="${value}"$1`);
const withoutAttr = (tag: string, name: string): string => tag.replace(new RegExp(`\\s${name}="[^"]*"`, "g"), "");

/** One `w:rFonts` tag in the new font; a glyph font is left as it is. */
function refont(tag: string, font: string): string {
  const named = attr(tag, "w:ascii") ?? attr(tag, "w:hAnsi");
  if (named && GLYPH_FONTS.has(named.toLowerCase())) return tag;
  let t = tag;
  for (const theme of ["w:asciiTheme", "w:hAnsiTheme", "w:cstheme"]) t = withoutAttr(t, theme);
  for (const name of ["w:ascii", "w:hAnsi", "w:cs"]) t = withAttr(t, name, font);
  return t;
}

/** One run-properties block in the format. */
function formatRunProps(rPr: string, f: DocumentFormat, sizes: boolean): string {
  let out = rPr;
  if (f.font) {
    const fontsTag = /<w:rFonts\b[^>]*\/>/.exec(out)?.[0];
    const named = fontsTag ? (attr(fontsTag, "w:ascii") ?? "") : "";
    const heavy = HEAVY_WEIGHT.test(named) ? HEAVY_FACE[f.font] : undefined;
    if (fontsTag) out = out.replace(fontsTag, refont(fontsTag, heavy ?? f.font));
    if (!heavy && BOLD_WEIGHT.test(named) && !/<w:b(\s[^>]*)?\/>/.test(out)) out = out.replace(/(<w:rFonts\b[^>]*\/>)/, "$1<w:b/>");
  }
  if (sizes && f.size_pt !== null) {
    const min = Math.round(f.size_pt * 2);
    const raise = (v: string): string => {
      const n = Number(v);
      return Number.isFinite(n) && n >= SPACER_HALF_POINTS && n < min ? String(min) : v;
    };
    const sz = /<w:sz\s+w:val="(\d+)"\s*\/>/.exec(out);
    if (sz) {
      // Complex-script text follows the size, so a right-to-left or Arabic run is not left smaller.
      const next = raise(sz[1]);
      out = out.replace(sz[0], `<w:sz w:val="${next}"/>`);
      if (Number(next) >= SPACER_HALF_POINTS) {
        out = /<w:szCs\s+w:val="\d+"\s*\/>/.test(out) ? out.replace(/<w:szCs\s+w:val="\d+"\s*\/>/, `<w:szCs w:val="${next}"/>`) : out.replace(`<w:sz w:val="${next}"/>`, `<w:sz w:val="${next}"/><w:szCs w:val="${next}"/>`);
      }
    } else {
      out = out.replace(/<w:szCs\s+w:val="(\d+)"\s*\/>/, (_w, v: string) => `<w:szCs w:val="${raise(v)}"/>`);
    }
  }
  return out;
}

/** Every run-properties block in some XML. */
const formatAllRunProps = (xml: string, f: DocumentFormat, sizes: boolean): string =>
  xml.replace(/<w:rPr>[\s\S]*?<\/w:rPr>/g, (rPr) => formatRunProps(rPr, f, sizes));

const lineOf = (f: DocumentFormat): number | null => (f.line_spacing === null ? null : Math.round(f.line_spacing * 240));

/** A proportional `w:spacing` set to the format's line spacing; exact and at-least spacing stay. */
function respace(tag: string, line: number): string {
  // A run's character spacing (`w:val`) shares the tag name; only paragraph spacing has a line.
  if (attr(tag, "w:val") !== null) return tag;
  const rule = attr(tag, "w:lineRule");
  if (rule && rule !== "auto") return tag;
  return withAttr(withAttr(tag, "w:line", String(line)), "w:lineRule", "auto");
}

/** A style's own size in half-points, its parent, and its type, as the template has them. */
type StyleSize = { type: string; based: string | null; sz: number | null };

function styleSizes(xml: string): { styles: Map<string, StyleSize>; fallback: number } {
  const styles = new Map<string, StyleSize>();
  for (const style of xml.match(/<w:style\b[^>]*>[\s\S]*?<\/w:style>/g) ?? []) {
    const open = /<w:style\b[^>]*>/.exec(style)![0];
    const sz = /<w:rPr>[\s\S]*?<w:sz\s+w:val="(\d+)"[\s\S]*?<\/w:rPr>/.exec(style)?.[1];
    styles.set(attr(open, "w:styleId") ?? "", { type: attr(open, "w:type") ?? "", based: /<w:basedOn\s+w:val="([^"]*)"/.exec(style)?.[1] ?? null, sz: sz ? Number(sz) : null });
  }
  const def = /<w:rPrDefault>[\s\S]*?<w:sz\s+w:val="(\d+)"[\s\S]*?<\/w:rPrDefault>/.exec(xml)?.[1];
  return { styles, fallback: def ? Number(def) : 20 };
}

/** The size a paragraph style draws at in the template: its own, else its parent's, else the default. */
function inheritedSize(id: string, sizes: ReturnType<typeof styleSizes>): number {
  const seen = new Set<string>();
  for (let s = sizes.styles.get(id); s && !seen.has(id); id = s.based ?? "", s = sizes.styles.get(id)) {
    seen.add(id);
    if (s.sz !== null) return s.sz;
    if (!s.based) break;
  }
  return sizes.fallback;
}

/**
 * With a body-only size, a header or footer paragraph style with no size of its own would take the
 * raised default. It is given the size it had in the template first, so it keeps it.
 */
function pinFurnitureSize(style: string, id: string, sizes: ReturnType<typeof styleSizes>): string {
  const own = sizes.styles.get(id);
  if (!own || own.type !== "paragraph" || own.sz !== null) return style;
  const v = inheritedSize(id, sizes);
  const tags = `<w:sz w:val="${v}"/><w:szCs w:val="${v}"/>`;
  return /<w:rPr>[\s\S]*?<\/w:rPr>/.test(style) ? style.replace(/<\/w:rPr>/, `${tags}</w:rPr>`) : style.replace("</w:style>", `<w:rPr>${tags}</w:rPr></w:style>`);
}

function formatStyles(xml: string, f: DocumentFormat): string {
  const original = styleSizes(xml);
  let out = xml;
  // Defaults: text with no size or font of its own takes these, so they must be stated.
  out = out.replace(/<w:rPrDefault>([\s\S]*?)<\/w:rPrDefault>/, (whole, inner: string) => {
    let rPr = /<w:rPr>[\s\S]*?<\/w:rPr>/.exec(inner)?.[0] ?? "<w:rPr></w:rPr>";
    if (f.font && !/<w:rFonts\b/.test(rPr)) rPr = rPr.replace("<w:rPr>", `<w:rPr><w:rFonts w:ascii="${f.font}" w:hAnsi="${f.font}" w:cs="${f.font}"/>`);
    if (f.size_pt !== null && !/<w:sz\s/.test(rPr)) rPr = rPr.replace("</w:rPr>", '<w:sz w:val="20"/><w:szCs w:val="20"/></w:rPr>');
    return `<w:rPrDefault>${formatRunProps(rPr, f, true)}</w:rPrDefault>`;
  });
  const line = lineOf(f);
  if (line !== null) {
    out = out.replace(/<w:pPrDefault>[\s\S]*?<\/w:pPrDefault>/, (block) =>
      /<w:spacing\b[^>]*\/>/.test(block) ? block.replace(/<w:spacing\b[^>]*\/>/, (s) => respace(s, line)) : block.replace("</w:pPr>", `<w:spacing w:line="${line}" w:lineRule="auto"/></w:pPr>`),
    );
  }
  out = out.replace(/<w:style\b[^>]*>[\s\S]*?<\/w:style>/g, (style) => {
    const id = attr(/<w:style\b[^>]*>/.exec(style)![0], "w:styleId") ?? "";
    const furniture = f.size_scope === "body_text" && FURNITURE_STYLES.test(id);
    let s = formatAllRunProps(furniture && f.size_pt !== null ? pinFurnitureSize(style, id, original) : style, f, !furniture);
    if (line !== null && /w:type="paragraph"/.test(style) && !OWN_SPACING_STYLES.test(id)) s = s.replace(/<w:pPr>[\s\S]*?<\/w:pPr>/, (pPr) => pPr.replace(/<w:spacing\b[^>]*\/>/g, (sp) => respace(sp, line)));
    return s;
  });
  return out;
}

/** Numbering: a bullet level keeps its glyph font and size; a numbered level takes the format. */
const formatNumbering = (xml: string, f: DocumentFormat): string =>
  xml.replace(/<w:lvl\b[^>]*>[\s\S]*?<\/w:lvl>/g, (lvl) => (/<w:numFmt\s+w:val="bullet"/.test(lvl) ? lvl : formatAllRunProps(lvl, f, true)));

function formatBody(xml: string, f: DocumentFormat, sizes: boolean, opts: FormatOptions): string {
  let out = formatAllRunProps(xml, f, sizes);
  const line = lineOf(f);
  if (line !== null) {
    out = out.replace(/<w:pPr>[\s\S]*?<\/w:pPr>/g, (pPr) => {
      const style = /<w:pStyle\s+w:val="([^"]*)"/.exec(pPr)?.[1] ?? "";
      return OWN_SPACING_STYLES.test(style) ? pPr : pPr.replace(/<w:spacing\b[^>]*\/>/, (s) => (attr(s, "w:line") ? respace(s, line) : s));
    });
  }
  if (f.margins_in) {
    const m = f.margins_in;
    const tw = (inches: number) => String(Math.round(inches * 1440));
    let section = 0;
    out = out.replace(/<w:pgMar\b[^>]*\/>/g, (tag) => {
      section += 1;
      if (opts.coverSection && section === 1) return tag;
      return withAttr(withAttr(withAttr(withAttr(tag, "w:top", tw(m.top)), "w:right", tw(m.right)), "w:bottom", tw(m.bottom)), "w:left", tw(m.left));
    });
  }
  return out;
}

/** The theme's heading and body fonts, which text with a theme link (now removed) or no font falls back to. */
const formatTheme = (xml: string, f: DocumentFormat): string =>
  f.font ? xml.replace(/(<a:(?:majorFont|minorFont)>\s*<a:latin\s+typeface=")[^"]*(")/g, `$1${f.font}$2`) : xml;

/** One part of a Word package in the format. Parts the format does not reach come back as they are. */
export function formatPart(name: string, xml: string, f: DocumentFormat, opts: FormatOptions): string {
  switch (partKind(name)) {
    case "styles":
      return formatStyles(xml, f);
    case "numbering":
      return formatNumbering(xml, f);
    case "theme":
      return formatTheme(xml, f);
    case "document":
      return formatBody(xml, f, true, opts);
    case "furniture":
      return formatBody(xml, f, f.size_scope === "all_text", { coverSection: false });
    default:
      return xml;
  }
}

/** A Word file in the format. The template's format gives back the very same bytes. */
export async function formatDocx(buffer: Buffer, f: DocumentFormat, opts: FormatOptions): Promise<Buffer> {
  if (isTemplateFormat(f)) return buffer;
  const zip = await JSZip.loadAsync(buffer);
  for (const name of Object.keys(zip.files)) {
    if (!partKind(name)) continue;
    const xml = await zip.file(name)!.async("string");
    const next = formatPart(name, xml, f, opts);
    if (next !== xml) zip.file(name, next);
  }
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}
