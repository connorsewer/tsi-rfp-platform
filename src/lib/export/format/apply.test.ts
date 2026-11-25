import fs from "node:fs";
import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import { readTaggedDocx } from "../upload";
import { FIELD_KEYS } from "../proposal/build";
import { fillProposal, type ProposalFields, type ProposalInput } from "../proposal/fill";
import { TEMPLATE_IDS, templatePath } from "../proposal/templates";
import { formatDocx, formatPart, partKind } from "./apply";
import { TEMPLATE_FORMAT, type DocumentFormat } from "./format";

/** An RFP that asks for Arial at 12 pt or larger: body text and tables at 12 pt, headers and footers at their standard size. */
const ARIAL_12: DocumentFormat = { font: "Arial", size_pt: 12, size_scope: "body_text", line_spacing: null, margins_in: null };
const FURNITURE = /w:styleId="(Header|Footer|HeaderChar|FooterChar|TSIHeader|TSIFooter|TSIPageNumber|PageNumber)"/;

const A = "9281c018-9216-40bc-92c6-03d41211f61d";
const fields = Object.fromEntries(FIELD_KEYS.map((k) => [k, ""])) as unknown as ProposalFields;
Object.assign(fields, { response_title: "Out of state account recovery", client: "Example Toll Authority", rfp_title: "Debt Collection Services", summary: "The authority needs **more recovered**.\n\n• Proven program\n• Compliance first", lead: "TSI recovers more." });

const input = (template: (typeof TEMPLATE_IDS)[number], cover: ProposalInput["cover"] = "editorial"): ProposalInput => ({
  template,
  cover,
  lockup: "tsi",
  fields,
  body: [
    { kind: "heading", level: 1, text: "Work plan" },
    { kind: "question", label: "2.1", text: "Describe your approach.", answer: { tag: `tsi:r:${A}:2:s`, alias: "Answer 2.1", text: "We recover tolls.\n\n• One\n• Two\n\n1. First\n2. Second\n\n| Step | Days |\n| --- | --- |\n| Notice | 30 |" } },
  ],
  appendices: ["Certificate of Insurance"],
});

const partsOf = async (buffer: Buffer): Promise<Record<string, string>> => {
  const zip = await JSZip.loadAsync(buffer);
  const out: Record<string, string> = {};
  for (const name of Object.keys(zip.files)) if (partKind(name)) out[name] = await zip.file(name)!.async("string");
  return out;
};

const GLYPHS = /^(Symbol|Wingdings( \d)?|Webdings|MS Gothic|Segoe UI Symbol)$/;

describe("a document format on the proposal (D-575)", () => {
  for (const id of TEMPLATE_IDS) {
    for (const cover of ["editorial", "full_bleed"] as const) {
      it(`puts every word of the ${id} proposal (${cover} cover) in Arial, at least 12 pt, and it still uploads the same`, async () => {
        const plain = (await fillProposal(fs.readFileSync(templatePath(id)), input(id, cover))).buffer;
        const formatted = await formatDocx(plain, ARIAL_12, { coverSection: true });
        const parts = await partsOf(formatted);

        for (const [name, xml] of Object.entries(parts)) {
          if (partKind(name) === "theme") {
            for (const m of xml.matchAll(/<a:(?:majorFont|minorFont)>\s*<a:latin\s+typeface="([^"]*)"/g)) expect(m[1], name).toBe("Arial");
            continue;
          }
          // Theme links override a named font, so none may be left.
          expect(xml, name).not.toMatch(/w:(asciiTheme|hAnsiTheme|cstheme)=/);
          // Bullet levels keep their glyph font; every other text font is Arial, or Arial Black for the heavy headings.
          const scan = partKind(name) === "numbering" ? xml.replace(/<w:lvl\b[^>]*>[\s\S]*?<\/w:lvl>/g, (l) => (/<w:numFmt\s+w:val="bullet"/.test(l) ? "" : l)) : xml;
          for (const m of scan.matchAll(/<w:rFonts\b[^>]*\sw:ascii="([^"]*)"/g)) if (!GLYPHS.test(m[1])) expect(m[1], name).toMatch(/^Arial( Black)?$/);
          // No text under 12 pt; spacer rows under 4 pt are layout and stay. Complex-script size follows.
          // Headers and footers keep their standard size.
          if (partKind(name) === "furniture") continue;
          const sized = partKind(name) === "styles" ? scan.replace(/<w:style\b[^>]*>[\s\S]*?<\/w:style>/g, (st) => (FURNITURE.test(st) ? "" : st)) : scan;
          for (const rPr of sized.match(/<w:rPr>[\s\S]*?<\/w:rPr>/g) ?? []) {
            const sz = /<w:sz\s+w:val="(\d+)"/.exec(rPr)?.[1];
            const szCs = /<w:szCs\s+w:val="(\d+)"/.exec(rPr)?.[1];
            for (const v of [sz, szCs]) if (v && Number(v) >= 8) expect(Number(v), `${name} ${rPr}`).toBeGreaterThanOrEqual(24);
            if (sz && Number(sz) >= 8) expect(szCs, `${name} ${rPr}`).toBe(sz);
          }
        }
        // Text with no size of its own takes the default, so the default is 12 pt or more.
        const def = /<w:rPrDefault>[\s\S]*?<w:sz\s+w:val="(\d+)"/.exec(parts["word/styles.xml"])?.[1];
        expect(Number(def)).toBeGreaterThanOrEqual(24);
        // Bullets still draw as bullets.
        expect(parts["word/numbering.xml"]).toMatch(/w:ascii="Symbol"/);

        // The team edits the file and uploads it again: the same answers and lines come back.
        const before = await readTaggedDocx(plain);
        const after = await readTaggedDocx(formatted);
        expect(after.items).toEqual(before.items);
        expect(after.lines).toEqual(before.lines);
        expect(after.unknownTags).toBe(before.unknownTags);

        // Only properties change: the same runs and the same words, in the same order.
        const runs = (xml: string) => (xml.match(/<w:r[ >]/g) ?? []).length;
        const words = (xml: string) => (xml.match(/<w:t(?:\s[^>]*)?>[^<]*<\/w:t>/g) ?? []).map((t) => t.replace(/<[^>]+>/g, "")).join("|");
        const plainDoc = (await partsOf(plain))["word/document.xml"];
        expect(runs(parts["word/document.xml"])).toBe(runs(plainDoc));
        expect(words(parts["word/document.xml"])).toBe(words(plainDoc));
      });
    }
  }

  it("leaves larger text larger: headings keep their size", async () => {
    const plain = (await fillProposal(fs.readFileSync(templatePath("tsi")), input("tsi"))).buffer;
    const before = await partsOf(plain);
    const after = await partsOf(await formatDocx(plain, ARIAL_12, { coverSection: true }));
    const h2 = (xml: string) => /<w:style\b[^>]*w:styleId="Heading2"[\s\S]*?<w:sz\s+w:val="(\d+)"/.exec(xml)?.[1];
    expect(Number(h2(before["word/styles.xml"]))).toBeGreaterThan(24);
    expect(h2(after["word/styles.xml"])).toBe(h2(before["word/styles.xml"]));
  });

  it("prints the template exactly when no format is set", async () => {
    const plain = (await fillProposal(fs.readFileSync(templatePath("tsi")), input("tsi"))).buffer;
    expect((await formatDocx(plain, TEMPLATE_FORMAT, { coverSection: true })).equals(plain)).toBe(true);
  });

  it("turns Poppins's heavy weights to bold and its light ones to regular", () => {
    const styles = '<w:styles><w:style w:type="paragraph" w:styleId="A"><w:rPr><w:rFonts w:ascii="Poppins Black" w:hAnsi="Poppins Black"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="B"><w:rPr><w:rFonts w:ascii="Poppins Medium" w:hAnsi="Poppins Medium"/></w:rPr></w:style></w:styles>';
    const out = formatPart("word/styles.xml", styles, ARIAL_12, { coverSection: false });
    // Arial has its own heavy face; another font is bold.
    expect(out).toContain('<w:rFonts w:ascii="Arial Black" w:hAnsi="Arial Black" w:cs="Arial Black"/></w:rPr>');
    expect(formatPart("word/styles.xml", styles, { ...ARIAL_12, font: "Calibri" }, { coverSection: false })).toContain('<w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:cs="Calibri"/><w:b/>');
    expect(out).toMatch(/w:styleId="B"><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:cs="Arial"\/><\/w:rPr>/);
  });

  it("gives a numbered list the new font and keeps a bullet's glyph", () => {
    const numbering =
      '<w:numbering><w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/><w:rPr><w:rFonts w:ascii="Courier New" w:hAnsi="Courier New"/><w:sz w:val="16"/></w:rPr></w:lvl><w:lvl w:ilvl="1"><w:numFmt w:val="decimal"/><w:rPr><w:rFonts w:ascii="Poppins" w:hAnsi="Poppins"/></w:rPr></w:lvl></w:numbering>';
    const out = formatPart("word/numbering.xml", numbering, ARIAL_12, { coverSection: false });
    expect(out).toContain('<w:rFonts w:ascii="Courier New" w:hAnsi="Courier New"/><w:sz w:val="16"/>');
    expect(out).toContain('<w:numFmt w:val="decimal"/><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:cs="Arial"/>');
  });

  it("keeps headers and footers at their standard size unless the size covers every word", () => {
    const footer = '<w:ftr><w:p><w:r><w:rPr><w:sz w:val="16"/></w:rPr><w:t>Page 1</w:t></w:r></w:p></w:ftr>';
    expect(formatPart("word/footer1.xml", footer, ARIAL_12, { coverSection: false })).toContain('<w:sz w:val="16"/>');
    expect(formatPart("word/footer1.xml", footer, { ...ARIAL_12, size_scope: "all_text" }, { coverSection: false })).toContain('<w:sz w:val="24"/><w:szCs w:val="24"/>');
  });

  it("keeps a header style with no size of its own at the template size, while body text is raised", () => {
    const styles =
      '<w:styles><w:docDefaults><w:rPrDefault><w:rPr><w:sz w:val="18"/></w:rPr></w:rPrDefault></w:docDefaults>' +
      '<w:style w:type="paragraph" w:styleId="Normal"><w:rPr><w:sz w:val="20"/></w:rPr></w:style>' +
      '<w:style w:type="paragraph" w:styleId="Header"><w:basedOn w:val="Normal"/><w:pPr><w:jc w:val="right"/></w:pPr></w:style>' +
      '<w:style w:type="paragraph" w:styleId="Footer"><w:basedOn w:val="Normal"/></w:style></w:styles>';
    const out = formatPart("word/styles.xml", styles, ARIAL_12, { coverSection: false });
    expect(out).toContain('w:styleId="Normal"><w:rPr><w:sz w:val="24"/><w:szCs w:val="24"/>');
    expect(out).toMatch(/w:styleId="Header">[\s\S]*?<w:sz w:val="20"\/><w:szCs w:val="20"\/>[\s\S]*?<\/w:style>/);
    expect(out).toMatch(/w:styleId="Footer">[\s\S]*?<w:sz w:val="20"\/>[\s\S]*?<\/w:style>/);
    const all = formatPart("word/styles.xml", styles, { ...ARIAL_12, size_scope: "all_text" }, { coverSection: false });
    expect(all).not.toMatch(/w:styleId="Header">[\s\S]*?<w:sz w:val="20"/);
  });

  it("sets body line spacing and margins, and leaves headings, exact spacing and the cover as they are", () => {
    const f: DocumentFormat = { ...TEMPLATE_FORMAT, line_spacing: 1, margins_in: { top: 1, right: 1, bottom: 1, left: 1 } };
    const doc =
      '<w:body><w:p><w:pPr><w:sectPr><w:pgMar w:top="1728" w:right="1325" w:bottom="1296" w:left="1325"/></w:sectPr></w:pPr></w:p>' +
      '<w:p><w:pPr><w:spacing w:after="200" w:line="276" w:lineRule="auto"/></w:pPr></w:p>' +
      '<w:p><w:pPr><w:pStyle w:val="Heading1"/><w:spacing w:line="300" w:lineRule="auto"/></w:pPr></w:p>' +
      '<w:p><w:pPr><w:spacing w:line="200" w:lineRule="exact"/><w:rPr><w:spacing w:val="10"/></w:rPr></w:pPr></w:p>' +
      '<w:sectPr><w:pgMar w:top="1440" w:right="1440" w:bottom="1368" w:left="1440"/></w:sectPr></w:body>';
    const out = formatPart("word/document.xml", doc, f, { coverSection: true });
    expect(out).toContain('<w:pgMar w:top="1728" w:right="1325" w:bottom="1296" w:left="1325"/>');
    expect(out).toContain('<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/>');
    expect(out).toContain('<w:spacing w:after="200" w:line="240" w:lineRule="auto"/>');
    expect(out).toContain('<w:spacing w:line="300" w:lineRule="auto"/>');
    expect(out).toContain('<w:spacing w:line="200" w:lineRule="exact"/>');
    expect(out).toContain('<w:spacing w:val="10"/>');
  });
});
