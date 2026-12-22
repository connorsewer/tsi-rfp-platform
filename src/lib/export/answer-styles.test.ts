import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { seedPeople } from "@/test/people";
import { CHARACTER_STYLES } from "@/lib/export/styles/offered";
import { PARAGRAPH_STYLES } from "@/lib/text/rich";
import { formatDocx } from "./format/apply";
import { TEMPLATE_IDS, type TemplateId } from "./proposal/templates";
import { buildProposal, saveProposalSettings } from "./proposal/build";
import { readTaggedDocx } from "./upload";
import { answersWorkingCopy } from "./word";

/**
 * D-653, the day-one test: every offered style a writer picks prints in its TSI style in every
 * proposal template and in the working copy, and comes back from Word as the same stored line. A
 * style that is not offered prints and comes back as Body text, with no mark in the words.
 */
const MARKED = PARAGRAPH_STYLES.filter((p) => p.mark.startsWith("[["));
/** D-653: each word style on some words, plain and inside bold, in a body line and in a Lead line. */
const RUNS = CHARACTER_STYLES.map((c) => `Costs fell by [[run:${c.id}]]words in ${c.label}[[/run]] and **[[run:${c.id}]]bold in ${c.label}[[/run]] here** too.`);
const answer = [...MARKED.map((p, i) => `${p.mark}Line ${i} in ${p.label}`), "# A heading", "Plain body words.", ...RUNS, `[[style:lead]] A lead with [[run:light-blue]]blue in a lead[[/run]].`].join("\n\n");
const unknown = "[[style:retired-style]] Words in a style no longer offered";
const stored = `${answer}\n\n${unknown}`;
const readBack = `${answer}\n\nWords in a style no longer offered`;

function seed() {
  const db: Db = openDb(":memory:");
  seedPeople(db, "lee.writer");
  const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "Collections Services", issuer_name: "City Water", line_of_business: "ARM" }).returning().get();
  const row = (ordinal: number, values: Partial<typeof S.requirements.$inferInsert>) =>
    db.insert(S.requirements).values({ rfp_id: rfp.rfp_id, ordinal, requirement_text: "", normalized_requirement: "", category: "general", ...values }).returning().get();
  row(0, { kind: "heading", heading_level: 1, requirement_text: "Company" });
  const q = row(1, { requirement_text: "Describe your staffing.", source_label: "4.02" });
  db.insert(S.response_items).values({ rfp_id: rfp.rfp_id, requirement_id: q.requirement_id, version: 1, status: "approved", response_text: stored }).run();
  return { db, rfp_id: rfp.rfp_id, q };
}

async function styledParagraphs(buffer: Buffer): Promise<Map<string, string>> {
  const xml = await (await JSZip.loadAsync(buffer)).file("word/document.xml")!.async("string");
  const out = new Map<string, string>();
  for (const p of xml.match(/<w:p\b(?:(?!<\/w:p>)[\s\S])*?<\/w:p>/g) ?? []) {
    const words = [...p.matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>/g)].map((m) => m[1]).join("");
    const style = /<w:pStyle w:val="([^"]+)"\/>/.exec(p)?.[1] ?? "";
    if (words.startsWith("Line ") || words.startsWith("Words in a style")) out.set(words, style);
  }
  return out;
}

/** D-653: each word style's runs, by their words: the run's Word style, and whether it sets a colour of its own. */
async function styledRuns(buffer: Buffer): Promise<Map<string, { rPr: string }>> {
  const xml = await (await JSZip.loadAsync(buffer)).file("word/document.xml")!.async("string");
  const out = new Map<string, { rPr: string }>();
  for (const r of xml.match(/<w:r>(?:(?!<\/w:r>)[\s\S])*?<\/w:r>/g) ?? []) {
    const words = /<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>/.exec(r)?.[1] ?? "";
    if (/ in (Dark|Light) blue$|^blue in a lead$/.test(words)) out.set(words, { rPr: /<w:rPr>[\s\S]*?<\/w:rPr>/.exec(r)?.[0] ?? "" });
  }
  return out;
}

function expectRuns(runs: Map<string, { rPr: string }>, where: string) {
  for (const c of CHARACTER_STYLES) {
    for (const words of [`words in ${c.label}`, `bold in ${c.label}`]) {
      const rPr = runs.get(words)?.rPr ?? "";
      // Word's schema puts the run's style first; a colour of its own would hide the style's.
      expect(rPr, `${where}: ${words}`).toMatch(new RegExp(`^<w:rPr><w:rStyle w:val="${c.word}"/>`));
      expect(rPr, `${where}: ${words}`).not.toContain("<w:color");
      expect(/<w:b\/>/.test(rPr), `${where}: ${words}`).toBe(words.startsWith("bold"));
    }
  }
  expect(runs.get("blue in a lead")?.rPr, where).toMatch(/^<w:rPr><w:rStyle w:val="TSICharacterStyleLightBlue"\/>/);
}

function expectStyles(printed: Map<string, string>, where: string) {
  MARKED.forEach((p, i) => expect(printed.get(`Line ${i} in ${p.label}`), `${where}: ${p.label}`).toBe(p.word));
  expect([...printed.keys()].some((w) => w.includes("[[style")), where).toBe(false);
  expect(["", "TSIBodyText", "TSIBodyTextNoSpaceBefore", "TSIBodyTextNoSpaceAfter", "TSIBodyTextNoSpaceBeforeAfter"], where).toContain(printed.get("Words in a style no longer offered"));
}

describe("every offered answer style, through Word and back (D-653)", () => {
  it.each(TEMPLATE_IDS)("prints in its TSI style in the %s template and reads back the same", async (template: TemplateId) => {
    const { db, rfp_id, q } = seed();
    expect(saveProposalSettings(db, { rfp_id, actor_id: "lee.writer", choices: { template } }).ok).toBe(true);
    const { buffer } = await buildProposal(db, rfp_id);
    expectStyles(await styledParagraphs(buffer), template);
    expectRuns(await styledRuns(buffer), template);
    const { items } = await readTaggedDocx(buffer);
    expect(items.find((i) => i.tag.target_id === q.requirement_id)?.text).toBe(readBack);
    expect(items.map((i) => i.restyled), template).toEqual(items.map(() => 0));
    const styles = await (await JSZip.loadAsync(buffer)).file("word/styles.xml")!.async("string");
    for (const c of CHARACTER_STYLES) expect(styles, `${template}: ${c.label}`).toContain(`w:styleId="${c.word}"`);
  });

  it("keeps each word style through a document format (D-575)", async () => {
    const { db, rfp_id, q } = seed();
    const { buffer } = await buildProposal(db, rfp_id);
    const formatted = await formatDocx(buffer, { font: "Arial", size_pt: 12, size_scope: "body_text", line_spacing: null, margins_in: null }, { coverSection: true });
    expectRuns(await styledRuns(formatted), "Arial 12");
    expect((await readTaggedDocx(formatted)).items.find((i) => i.tag.target_id === q.requirement_id)?.text).toBe(readBack);
  });

  it("counts a paragraph a person put in a Word style Signet does not keep, and reads it as Body text", async () => {
    const { db, rfp_id, q } = seed();
    const zip = await JSZip.loadAsync((await buildProposal(db, rfp_id)).buffer);
    const xml = await zip.file("word/document.xml")!.async("string");
    const restyle = (words: string, style: string) => (x: string) =>
      x.replace(/<w:p\b(?:(?!<\/w:p>)[\s\S])*?<\/w:p>/g, (p) => (p.includes(`>${words}<`) ? p.replace(/<w:pStyle w:val="[^"]+"\/>/, `<w:pStyle w:val="${style}"/>`) : p));
    zip.file("word/document.xml", restyle("Words in a style no longer offered", "TSIEyebrow")(restyle("Plain body words.", "Quote")(xml)));
    const item = (await readTaggedDocx(await zip.generateAsync({ type: "nodebuffer" }))).items.find((i) => i.tag.target_id === q.requirement_id)!;
    expect(item.text).toBe(readBack);
    expect(item.restyled).toBe(2);
  });

  it("prints in its TSI style in the working copy and reads back the same", async () => {
    const { db, rfp_id } = seed();
    const { buffer } = await answersWorkingCopy(db, rfp_id);
    expectStyles(await styledParagraphs(buffer), "working copy");
    expectRuns(await styledRuns(buffer), "working copy");
    const xml = await (await JSZip.loadAsync(buffer)).file("word/styles.xml")!.async("string");
    for (const p of MARKED) expect(xml, p.label).toContain(`w:styleId="${p.word}"`);
    // Light blue is based on Dark blue, so the copy defines both.
    for (const c of CHARACTER_STYLES) expect(xml, c.label).toMatch(new RegExp(`<w:style w:type="character" w:styleId="${c.word}"`));
    expect((await readTaggedDocx(buffer)).items.at(-1)?.text).toBe(readBack);
    expect((await readTaggedDocx(buffer)).items.every((i) => i.restyled === 0)).toBe(true);
  });
});
