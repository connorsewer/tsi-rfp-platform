import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { seedPeople } from "@/test/people";
import { PARAGRAPH_STYLES } from "@/lib/text/rich";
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
const answer = [...MARKED.map((p, i) => `${p.mark}Line ${i} in ${p.label}`), "# A heading", "Plain body words."].join("\n\n");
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
    const { items } = await readTaggedDocx(buffer);
    expect(items.find((i) => i.tag.target_id === q.requirement_id)?.text).toBe(readBack);
  });

  it("prints in its TSI style in the working copy and reads back the same", async () => {
    const { db, rfp_id } = seed();
    const { buffer } = await answersWorkingCopy(db, rfp_id);
    expectStyles(await styledParagraphs(buffer), "working copy");
    const xml = await (await JSZip.loadAsync(buffer)).file("word/styles.xml")!.async("string");
    for (const p of MARKED) expect(xml, p.label).toContain(`w:styleId="${p.word}"`);
    expect((await readTaggedDocx(buffer)).items.at(-1)?.text).toBe(readBack);
  });
});
