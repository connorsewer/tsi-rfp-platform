import fs from "node:fs";
import JSZip from "jszip";
import sharp from "sharp";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { FigureFile } from "@/lib/exhibits/figure-files";
import { figureLine } from "@/lib/exhibits/figures";
import { fillProposal, type ProposalFields, type ProposalInput } from "./fill";
import { templatePath } from "./templates";

/**
 * Word refuses a file whose drawings, controls or bookmarks share an id, and the package reuses a stored
 * proposal only when the same input builds the same file. Both must hold for any response, not one example.
 */

const R = "5f1c2b7e-3d4a-4e8b-9c0d-1a2b3c4d5e6f";
const fields: ProposalFields = {
  response_title: "Recovery services for an invented county",
  client: "Invented County",
  rfp_number: "2031-042",
  rfp_title: "Collection Services",
  submitted_on: "March 3, 2031",
  buyer_name: "Robin Example",
  buyer_title: "Buyer",
  buyer_org: "Invented County",
  buyer_address: "1 Example Way",
  buyer_city: "Springfield, ZZ 00000",
  salutation: "Robin Example",
  outcome: "recover more",
  goal: "lower aged balances",
  contact_name: "Casey Sample",
  contact_title: "Proposal Lead",
  contact_email: "casey@example.com",
  contact_phone: "555.555.0100",
  lead: "TSI recovers more.",
  summary: "The county needs a partner that recovers more.",
  closing_line: "We would welcome a conversation.",
  closing_headline: "Let us talk",
  signer_name: "",
  signer_title: "",
  letter_body: "Thank you for the chance to respond.",
};

const FIGURES = ["chart", "map", "org"] as const;

let figures: Map<string, FigureFile> | undefined;
async function figureFiles() {
  if (figures) return figures;
  const bytes = await sharp({ create: { width: 40, height: 20, channels: 3, background: "#336699" } }).png().toBuffer();
  figures = new Map(FIGURES.map((id) => [id, { exhibit_id: id, name: `${id}.png`, type: "png", bytes, sha256: id, n: 1, w: 40, h: 20 } as FigureFile]));
  return figures;
}

/** A response body: headings, questions whose answers hold pictures, and matrix rows that link to them. */
const body = fc
  .array(
    fc.oneof(
      fc.record({ kind: fc.constant("heading" as const), level: fc.integer({ min: 1, max: 2 }) }),
      fc.record({ kind: fc.constant("question" as const), pictures: fc.array(fc.constantFrom(...FIGURES), { maxLength: 3 }), answerOnly: fc.boolean() }),
      fc.constant({ kind: "matrix" as const }),
    ),
    { minLength: 1, maxLength: 8 },
  )
  .map((items) =>
    items.map((item, i) => {
      if (item.kind === "heading") return { kind: "heading", level: item.level, text: `Section ${i}`, id: `h${i}` };
      if (item.kind === "matrix") return { kind: "matrix", level: 1, rows: [{ section: `${i}.1`, requirement: "Describe it.", comply: "Yes", notes: null, where: [{ ref: `${i}.1`, target_id: `q${i}` }] }] };
      const text = ["Our answer.", ...item.pictures.map((p) => figureLine(p))].join("\n\n");
      return { kind: "question", id: `q${i}`, label: `${i}.1`, text: "Describe it.", answer_only: item.answerOnly, answer: { tag: `tsi:r:${R}:${i}:s`, alias: `Answer ${i}.1`, text } };
    }),
  );

async function parts(buffer: Buffer): Promise<string[]> {
  const zip = await JSZip.loadAsync(buffer);
  return Promise.all(Object.keys(zip.files).filter((n) => /^word\/[^/]+\.xml$/.test(n)).map((n) => zip.file(n)!.async("string")));
}

const all = (xmls: string[], re: RegExp) => xmls.flatMap((x) => [...x.matchAll(re)].map((m) => m[1]));
const repeated = (ids: string[]) => ids.filter((id, i) => ids.indexOf(id) !== i);

describe("Word export ids, for any response", () => {
  const template = fs.readFileSync(templatePath("tsi"));

  it("never repeats a drawing, control or bookmark id, and builds the same file from the same input", async () => {
    await fc.assert(
      fc.asyncProperty(body, async (items) => {
        const input = { template: "tsi", cover: "editorial", lockup: "tsi", rfp_id: R, fields, figures: await figureFiles(), body: items, appendices: [] } as unknown as ProposalInput;
        const first = await parts((await fillProposal(template, input)).buffer);
        expect(repeated(all(first, /<wp:docPr\b[^>]*?\sid="(\d+)"/g))).toEqual([]);
        expect(repeated(all(first, /<w:sdtPr\b[^>]*>(?:(?!<\/w:sdtPr>)[\s\S])*?<w:id w:val="(-?\d+)"/g))).toEqual([]);
        expect(repeated(all(first, /<w:bookmarkStart\b[^>]*?w:id="(\d+)"/g))).toEqual([]);
        expect(await parts((await fillProposal(template, input)).buffer)).toEqual(first);
      }),
      { numRuns: 12 },
    );
  }, 60_000);
});
