import fs from "node:fs";
import path from "node:path";
import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import { PARAGRAPH_STYLES } from "@/lib/text/rich";
import { TEMPLATE_IDS, templatePath } from "../proposal/templates";
import { DEFAULT_SIZE, STYLE_CATALOG } from "./catalog.generated";
import { defaultSize, readStyles, withOwnSpacing, withTemplateStyles } from "./style-template";

const source = fs.readFileSync(path.join(process.cwd(), "assets/style-template/styles.xml"), "utf8");
const partOf = async (file: string, name: string) => (await JSZip.loadAsync(fs.readFileSync(file))).file(name)!.async("string");

describe("the TSI Style Template (D-653)", () => {
  it("the catalog is current (npm run styles:sync)", () => {
    expect(STYLE_CATALOG).toEqual(readStyles(withOwnSpacing(source)));
    expect(DEFAULT_SIZE).toBe(defaultSize(source));
  });

  it.each(TEMPLATE_IDS)("the %s proposal template has every Style Template style as the Style Template defines it", async (id) => {
    const styles = await partOf(templatePath(id), "word/styles.xml");
    expect(withTemplateStyles(styles, source), "run npm run styles:sync").toBe(styles);
    const byId = (a: { id: string }, b: { id: string }) => a.id.localeCompare(b.id);
    expect(readStyles(styles).filter((s) => STYLE_CATALOG.some((c) => c.id === s.id)).sort(byId)).toEqual([...STYLE_CATALOG].sort(byId));
  });

  it.each(TEMPLATE_IDS)("every list style in the %s template uses a list its own numbering defines", async (id) => {
    const styles = await partOf(templatePath(id), "word/styles.xml");
    const numbering = await partOf(templatePath(id), "word/numbering.xml");
    // numId 0 turns numbering off.
    const used = [...styles.matchAll(/<w:numPr>[\s\S]*?<w:numId w:val="(\d+)"/g)].map((m) => m[1]);
    for (const n of used.filter((n) => n !== "0")) expect(numbering).toContain(`<w:num w:numId="${n}"`);
  });

  it("each style the Style menu offers prints in a Style Template style of that name", () => {
    for (const p of PARAGRAPH_STYLES) expect(STYLE_CATALOG.find((s) => s.id === p.word)?.name).toBe(p.wordName);
  });
});

/** A paragraph style's spacing as Word applies it: its own, else its basedOn chain's, else the file's defaults. */
function resolvedSpacing(stylesXml: string, id: string, name: "before" | "after"): string | undefined {
  const styles = new Map([...stylesXml.matchAll(/<w:style\b[^>]*\bw:styleId="([^"]+)"[^>]*>[\s\S]*?<\/w:style>/g)].map((m) => [m[1], m[0]]));
  const own = (xml: string) => new RegExp(`<w:pPr>[\\s\\S]*?<w:spacing\\b[^>]*\\bw:${name}="(\\d+)"`).exec(xml)?.[1];
  for (let at: string | undefined = id, n = 0; at && n < 10; n++) {
    const xml: string = styles.get(at) ?? "";
    const v = own(xml);
    if (v !== undefined) return v;
    at = /<w:basedOn w:val="([^"]+)"/.exec(xml)?.[1];
  }
  return own(/<w:pPrDefault>[\s\S]*?<\/w:pPrDefault>/.exec(stylesXml)?.[0] ?? "");
}

describe("spacing as Word applies it (D-653)", () => {
  it.each(TEMPLATE_IDS)("each Style Template style in the %s template has the space before and after the Style Template gives it", async (id) => {
    const styles = await partOf(templatePath(id), "word/styles.xml");
    for (const s of STYLE_CATALOG.filter((c) => c.type === "paragraph"))
      for (const side of ["before", "after"] as const) expect(resolvedSpacing(styles, s.id, side) ?? "0", `${s.id} ${side}`).toBe(resolvedSpacing(source, s.id, side) ?? "0");
  });

  it("the catalog gives each paragraph style the space after Word applies", () => {
    for (const s of STYLE_CATALOG.filter((c) => c.type === "paragraph")) expect(String(s.paragraph.after ?? 0), s.id).toBe(resolvedSpacing(source, s.id, "after") ?? "0");
  });
});

describe("withTemplateStyles", () => {
  const style = (id: string, inner: string) => `<w:style w:type="paragraph" w:customStyle="1" w:styleId="${id}"><w:name w:val="${id}"/>${inner}</w:style>`;
  const doc = (...styles: string[]) => `<w:styles>${styles.join("")}</w:styles>`;

  it("replaces a TSI style, adds a missing one, and leaves Word's own and template-only styles", () => {
    const target = doc(style("Normal", "<w:rPr><w:sz w:val=\"22\"/></w:rPr>"), style("TSILead", "<w:rPr><w:sz w:val=\"20\"/></w:rPr>"), style("TSIEyebrow", ""));
    const from = doc(style("Normal", "<w:rPr><w:sz w:val=\"18\"/></w:rPr>"), style("TSILead", '<w:rsid w:val="00AA"/><w:rPr><w:sz w:val="24"/></w:rPr>'), style("TSIKPINumber", ""));
    expect(withTemplateStyles(target, from)).toBe(
      doc(style("Normal", "<w:rPr><w:sz w:val=\"22\"/></w:rPr>"), style("TSILead", "<w:rPr><w:sz w:val=\"24\"/></w:rPr>"), style("TSIEyebrow", ""), style("TSIKPINumber", "")),
    );
  });

  it("keeps the template's own list numbering", () => {
    const list = (n: number, indent: number) => style("TSIBulletList1", `<w:pPr><w:numPr><w:numId w:val="${n}"/></w:numPr><w:ind w:left="${indent}"/></w:pPr>`);
    expect(withTemplateStyles(doc(list(61, 360)), doc(list(1, 720)))).toBe(doc(list(61, 720)));
  });

  it("refuses to add a list style the template has no numbering for", () => {
    const list = style("TSIBulletList3", '<w:pPr><w:numPr><w:numId w:val="4"/></w:numPr></w:pPr>');
    expect(() => withTemplateStyles(doc(), doc(list))).toThrow(/numbering/);
  });
});
