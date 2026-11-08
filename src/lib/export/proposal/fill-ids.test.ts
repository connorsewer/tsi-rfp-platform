import fs from "node:fs";
import JSZip from "jszip";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import type { FigureFile } from "@/lib/exhibits/figure-files";
import { figureLine } from "@/lib/exhibits/figures";
import { fillProposal, type ProposalFields, type ProposalInput } from "./fill";
import { TEMPLATE_IDS, templatePath } from "./templates";

/** Word refuses a file whose drawings, controls or bookmarks share an id; one input always numbers the same. */

const R = "9281c018-9216-40bc-92c6-03d41211f61d";
const fields: ProposalFields = {
  response_title: "Revenue recovery for Acme Health",
  client: "Acme Health System",
  rfp_number: "2026-117",
  rfp_title: "Early-Out and Bad Debt Recovery Services",
  submitted_on: "October 19, 2026",
  buyer_name: "Jordan Rivera",
  buyer_title: "Director of Procurement",
  buyer_org: "Acme Health System",
  buyer_address: "100 Main Street",
  buyer_city: "Chicago, IL 60601",
  salutation: "Ms. Rivera",
  outcome: "lift recoveries",
  goal: "reduce aged A/R",
  contact_name: "Nikki Parker",
  contact_title: "Director, Proposal Management",
  contact_email: "nikki@example.com",
  contact_phone: "215.555.0100",
  lead: "TSI recovers more.",
  summary: "Acme needs a partner that can recover more.",
  closing_line: "We would welcome a conversation.",
  closing_headline: "Let us talk",
  signer_name: "",
  signer_title: "",
  letter_body: "On behalf of Transworld Systems Inc., thank you.",
};

async function figure(exhibit_id: string): Promise<FigureFile> {
  const bytes = await sharp({ create: { width: 40, height: 20, channels: 3, background: "#336699" } }).png().toBuffer();
  return { exhibit_id, name: `${exhibit_id}.png`, type: "png", bytes, sha256: exhibit_id, n: 1, w: 40, h: 20 };
}

async function input(template: (typeof TEMPLATE_IDS)[number]): Promise<ProposalInput> {
  const chart = await figure("chart");
  const map = await figure("map");
  return {
    template,
    cover: "editorial",
    lockup: "tsi",
    rfp_id: R,
    fields,
    figures: new Map([[chart.exhibit_id, chart], [map.exhibit_id, map]]),
    body: [
      { kind: "heading", level: 1, text: "Company background", id: "h1" },
      { kind: "matrix", level: 1, rows: [{ section: "3.1", requirement: "Describe your history.", comply: "Yes", notes: null, where: [{ ref: "3.1", target_id: "q1" }, { ref: "Company background", target_id: "h1" }] }] },
      { kind: "question", id: "q1", label: "3.1", text: "Describe your history.", answer: { tag: `tsi:r:${R}:2:s`, alias: "Answer 3.1", text: `Since 1971.\n\n${figureLine("chart")}\n\n${figureLine("map")}` } },
      { kind: "question", label: "3.2", text: "Describe your team.", answer: { tag: `tsi:r:${R}:3:s`, alias: "Answer 3.2", text: `Our team.\n\n${figureLine("chart")}` } },
    ],
    appendices: ["Certificate of Insurance"],
  } as ProposalInput;
}

async function parts(buffer: Buffer): Promise<string[]> {
  const zip = await JSZip.loadAsync(buffer);
  return Promise.all(Object.keys(zip.files).filter((n) => /^word\/[^/]+\.xml$/.test(n)).map((n) => zip.file(n)!.async("string")));
}

const all = (xmls: string[], re: RegExp) => xmls.flatMap((x) => [...x.matchAll(re)].map((m) => m[1]));
const repeated = (ids: string[]) => ids.filter((id, i) => ids.indexOf(id) !== i);

describe("Word export ids", () => {
  for (const id of TEMPLATE_IDS) {
    it(`never repeats a drawing, control or bookmark id in the ${id} template`, async () => {
      const xmls = await parts((await fillProposal(fs.readFileSync(templatePath(id)), await input(id))).buffer);
      const drawings = all(xmls, /<wp:docPr\b[^>]*?\sid="(\d+)"/g);
      expect(drawings.length).toBeGreaterThan(0);
      expect(repeated(drawings)).toEqual([]);
      expect(drawings.every((n) => Number(n) <= 4_294_967_295)).toBe(true);
      expect(repeated(all(xmls, /<w:sdtPr\b[^>]*>(?:(?!<\/w:sdtPr>)[\s\S])*?<w:id w:val="(-?\d+)"/g))).toEqual([]);
      const bookmarks = all(xmls, /<w:bookmarkStart\b[^>]*?w:id="(\d+)"/g);
      expect(bookmarks.length).toBeGreaterThan(0);
      expect(repeated(bookmarks)).toEqual([]);
    });
  }

  it("numbers the same input the same way, export after export", async () => {
    const template = fs.readFileSync(templatePath("tsi"));
    const first = await parts((await fillProposal(template, await input("tsi"))).buffer);
    const second = await parts((await fillProposal(template, await input("tsi"))).buffer);
    expect(second).toEqual(first);
  });

  it("keeps two exports at once apart", async () => {
    const template = fs.readFileSync(templatePath("tsi"));
    const alone = await parts((await fillProposal(template, await input("tsi"))).buffer);
    const [a, b] = await Promise.all([fillProposal(template, await input("tsi")), fillProposal(template, await input("tsi"))]);
    expect(await parts(a.buffer)).toEqual(alone);
    expect(await parts(b.buffer)).toEqual(alone);
  });

  it("passes over a control id the template already uses, and keeps pictures under Word's limit", async () => {
    const zip = await JSZip.loadAsync(fs.readFileSync(templatePath("tsi")));
    const doc = await zip.file("word/document.xml")!.async("string");
    // A date picker Word numbered 6100, and a picture Word numbered close to the top of its range.
    const own = '<w:sdt><w:sdtPr><w:id w:val="6100"/><w:date/></w:sdtPr><w:sdtContent><w:p><w:r><w:t>Date</w:t></w:r></w:p></w:sdtContent></w:sdt>';
    zip.file("word/document.xml", doc.replace("<w:body>", `<w:body>${own}`).replace(/(<wp:docPr\b[^>]*?\sid=")\d+"/, '$12147483600"'));
    const template = await zip.generateAsync({ type: "nodebuffer" });
    const xmls = await parts((await fillProposal(template, await input("tsi"))).buffer);
    expect(repeated(all(xmls, /<w:sdtPr\b[^>]*>(?:(?!<\/w:sdtPr>)[\s\S])*?<w:id w:val="(-?\d+)"/g))).toEqual([]);
    const drawings = all(xmls, /<wp:docPr\b[^>]*?\sid="(\d+)"/g);
    expect(repeated(drawings)).toEqual([]);
    expect(drawings.every((n) => Number(n) <= 2_147_483_647)).toBe(true);
  });

  it("starts each drawing id above the ones the template already holds", async () => {
    const template = fs.readFileSync(templatePath("tsi"));
    const own = Math.max(...all(await parts(template), /<(?:wp:docPr|pic:cNvPr)\b[^>]*?\sid="(\d+)"/g).map(Number));
    const xmls = await parts((await fillProposal(template, await input("tsi"))).buffer);
    const figureIds = [...xmls.join("").matchAll(/<wp:docPr id="(\d+)"[^>]*title="signet-figure:/g)].map((m) => Number(m[1]));
    expect(figureIds.length).toBe(3);
    expect(Math.min(...figureIds)).toBeGreaterThan(own);
  });
});
