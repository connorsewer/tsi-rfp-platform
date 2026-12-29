/**
 * D-653. The TSI Style Template is the one source of TSI's Word styles: their names, fonts, sizes,
 * colours and spacing. Its styles part is `assets/style-template/styles.xml`. `npm run styles:sync`
 * writes the catalog (`catalog.generated.ts`) from it and copies its styles into the five proposal
 * templates; `style-template.test.ts` fails while either is out of date.
 *
 * Pure functions on WordprocessingML text, so the catalog can be read anywhere, also in the browser.
 */

/** A TSI style as the template defines it. Sizes are Word half-points; spacing is twentieths of a point. */
export interface StyleDef {
  id: string;
  name: string;
  type: "paragraph" | "character" | "table";
  basedOn?: string;
  next?: string;
  run: {
    font?: string;
    size?: number;
    /** Hex, no "#". */
    color?: string;
    bold?: boolean;
    italic?: boolean;
    caps?: boolean;
    smallCaps?: boolean;
    /** Letter spacing, twentieths of a point. */
    tracking?: number;
  };
  paragraph: {
    before?: number;
    after?: number;
    /** With lineRule "auto", 240 is single spacing. */
    line?: number;
    lineRule?: string;
    indentLeft?: number;
    /** The style numbers its paragraphs (a bullet list); the numbering itself is each file's own. */
    numbered?: boolean;
  };
}

/** TSI's own styles; Word's built-in ones (Normal, Heading 1) stay each file's own. */
const OWN_STYLE = /^(TSI|DebtNext)/;
const STYLE = /<w:style\b[^>]*\bw:styleId="([^"]+)"[^>]*>[\s\S]*?<\/w:style>/g;

const attr = (xml: string, tag: string, name: string): string | undefined => {
  const el = new RegExp(`<w:${tag}\\b[^>]*?\\bw:${name}="([^"]*)"`).exec(xml);
  return el?.[1];
};
const num = (v: string | undefined) => (v === undefined ? undefined : Number(v));
/** An on/off property: present and not turned off with w:val="0" or "false". */
const on = (xml: string, tag: string) => {
  const el = new RegExp(`<w:${tag}(?:\\s[^>]*)?/>`).exec(xml);
  if (!el) return undefined;
  return !/w:val="(0|false)"/.test(el[0]);
};
const part = (xml: string, tag: "rPr" | "pPr") => new RegExp(`<w:${tag}>([\\s\\S]*?)</w:${tag}>`).exec(xml)?.[1] ?? "";
const clean = <T extends object>(o: T): T => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;

/** Each TSI style in a styles part, in the file's order. */
export function readStyles(stylesXml: string): StyleDef[] {
  const out: StyleDef[] = [];
  for (const m of stylesXml.matchAll(STYLE)) {
    const [xml, id] = m;
    if (!OWN_STYLE.test(id)) continue;
    const type = attr(xml, "style", "type");
    if (type !== "paragraph" && type !== "character" && type !== "table") continue;
    const r = part(xml, "rPr");
    const p = part(xml, "pPr");
    out.push(
      clean({
        id,
        name: attr(xml, "name", "val") ?? id,
        type,
        basedOn: attr(xml, "basedOn", "val"),
        next: attr(xml, "next", "val"),
        run: clean({
          font: attr(r, "rFonts", "ascii"),
          size: num(attr(r, "sz", "val")),
          color: attr(r, "color", "val"),
          bold: on(r, "b"),
          italic: on(r, "i"),
          caps: on(r, "caps"),
          smallCaps: on(r, "smallCaps"),
          tracking: num(attr(r, "spacing", "val")),
        }),
        paragraph: clean({
          before: num(attr(p, "spacing", "before")),
          after: num(attr(p, "spacing", "after")),
          line: num(attr(p, "spacing", "line")),
          lineRule: attr(p, "spacing", "lineRule"),
          indentLeft: num(attr(p, "ind", "left")),
          numbered: /<w:numPr>/.test(p) || undefined,
        }),
      }),
    );
  }
  return out;
}

/** The text size, in half-points, that a style with none of its own takes from the file's defaults. */
export function defaultSize(stylesXml: string): number {
  const run = /<w:rPrDefault>[\s\S]*?<\/w:rPrDefault>/.exec(stylesXml)?.[0] ?? "";
  return num(attr(run, "sz", "val")) ?? 20;
}

/**
 * The Style Template's styles part with each TSI paragraph style's space before and after written into
 * the style where it would otherwise come from the file's defaults. Each template has its own defaults
 * (the Style Template's space after is 8 pt, the proposal templates' 10 pt), so an inherited value
 * would change in the copy. A style that inherits its line spacing from the defaults is refused: the
 * Style Template's default line value is not a real one.
 */
export function withOwnSpacing(stylesXml: string): string {
  const styles = new Map<string, string>();
  for (const [xml, id] of stylesXml.matchAll(STYLE)) styles.set(id, xml);
  const defaults = /<w:pPrDefault>[\s\S]*?<\/w:pPrDefault>/.exec(stylesXml)?.[0] ?? "";
  const inherited = (id: string, name: string): boolean => {
    for (let at: string | undefined = id, n = 0; at && n < 10; n++) {
      const xml = styles.get(at) ?? "";
      if (attr(part(xml, "pPr"), "spacing", name) !== undefined) return false;
      at = attr(xml, "basedOn", "val");
    }
    return true;
  };
  return stylesXml.replace(STYLE, (xml, id: string) => {
    if (!OWN_STYLE.test(id) || attr(xml, "style", "type") !== "paragraph") return xml;
    if (inherited(id, "line") && attr(defaults, "spacing", "line") !== undefined) throw new Error(`${id} takes its line spacing from the file's defaults`);
    const add = (["before", "after"] as const).flatMap((name) => {
      const v = inherited(id, name) ? attr(defaults, "spacing", name) : undefined;
      return v === undefined ? [] : [`w:${name}="${v}"`];
    });
    if (!add.length) return xml;
    if (/<w:pPr>[\s\S]*?<w:spacing\b/.test(xml)) return xml.replace(/(<w:pPr>[\s\S]*?<w:spacing)\b/, `$1 ${add.join(" ")}`);
    if (/<w:pPr>/.test(xml)) return xml.replace("<w:pPr>", `<w:pPr><w:spacing ${add.join(" ")}/>`);
    return xml.replace(/(<w:rPr>|<\/w:style>)/, `<w:pPr><w:spacing ${add.join(" ")}/></w:pPr>$1`);
  });
}

const numIdOf = (styleXml: string) => /<w:numPr>[\s\S]*?<w:numId w:val="(\d+)"/.exec(styleXml)?.[1];

/**
 * A proposal template's styles part with every TSI style of the Style Template in it, as the Style
 * Template defines it. A style the template already has is replaced in place; one it lacks is added
 * at the end. A list style keeps the template's own list numbering (numbering ids differ by file).
 * Styles only the template has (its cover and résumé styles) and Word's own styles stay as they are.
 */
export function withTemplateStyles(target: string, source: string): string {
  const sourceStyles = new Map<string, string>();
  for (const [xml, id] of withOwnSpacing(source).matchAll(STYLE)) if (OWN_STYLE.test(id)) sourceStyles.set(id, xml.replace(/<w:rsid\b[^>]*\/>/g, ""));
  const seen = new Set<string>();
  let out = target.replace(STYLE, (xml, id: string) => {
    const from = sourceStyles.get(id);
    if (!from) return xml;
    seen.add(id);
    const own = numIdOf(xml);
    if (numIdOf(from) && !own) throw new Error(`${id} numbers its paragraphs in the Style Template but not in this template`);
    return own ? from.replace(/(<w:numPr>[\s\S]*?<w:numId w:val=")\d+(")/, `$1${own}$2`) : from;
  });
  const added = [...sourceStyles].filter(([id]) => !seen.has(id));
  for (const [id, xml] of added) if (numIdOf(xml)) throw new Error(`${id} is a list style the template does not have; its numbering cannot be copied`);
  if (added.length) out = out.replace("</w:styles>", `${added.map(([, xml]) => xml).join("")}</w:styles>`);
  return out;
}
