import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { asc, eq } from "drizzle-orm";
import { Document, Packer, Paragraph, TextRun } from "docx";
import { afterAll, describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import { expert_documents, package_items, people, portal_checklists, requirements, response_items, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { htmlLead, xmlLead } from "@/lib/ingest/passages/office";
import type { Principal } from "@/lib/actions/principal";
import { decomposeRequirements } from "./requirements";
import { rereadRequirements } from "./reread";
import { editRequirement, joinRows, joinWithNext, planJoin, splitRow } from "./edit";
import { unjoinRows } from "./requirement-undo";
import { joinPreview } from "./requirement-previews";
import { classified, createExtractStubGateway, passageClass } from "./stub-gateway";
import { isTitlePair, runInTitle, titleSplit } from "./title-split";
import type { Passage } from "@/lib/ingest/passages/types";
import { proposalBlocks } from "@/lib/ingest/proposal-reader/blocks";
import { shownBlock } from "@/lib/ingest/proposal-reader/read";

/** D-427: a bold title written in front of a question, in the same paragraph, becomes its own heading row. */

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "title-split-"));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

type Para = string | [bold: string, rest: string];

async function setup(paras: Para[]) {
  const db = openDb(":memory:");
  const rfp = db.insert(rfp_opportunities).values({ rfp_name: "Corvallis", issuer_name: "City", package_completeness_state: "complete_attested", lifecycle_state: "drafting" }).returning().get();
  db.insert(portal_checklists).values({ rfp_id: rfp.rfp_id, package_complete: true, attested_by: "nikki.parker" }).run();
  const doc = new Document({
    sections: [{ children: paras.map((p) => new Paragraph({ children: typeof p === "string" ? [new TextRun(p)] : [new TextRun({ text: p[0], bold: true }), new TextRun(p[1])] })) }],
  });
  const file = path.join(tmp, `${rfp.rfp_id}.docx`);
  fs.writeFileSync(file, await Packer.toBuffer(doc));
  db.insert(package_items)
    .values({ rfp_id: rfp.rfp_id, source_type: "portal_download", original_filename: "RFQ.docx", normalized_display_name: "RFQ", captured_by: "t", storage_reference: file, mime_type: DOCX, document_type: "solicitation" })
    .run();
  return { db, rfp_id: rfp.rfp_id };
}

type Kind = "question" | "instruction" | "heading" | "boilerplate";
/** Both reads, by passage ("P1"…): the first read's kind (and level, for a heading), and the second read's kind when it differs. */
const reads = (spec: Record<string, Kind | { kind: Kind; level?: number; parent?: string; second?: Kind }>) =>
  createExtractStubGateway({
    outputs: {
      "AI-TASK-036": (input: unknown) =>
        classified(
          (input as { passage_ids: string[] }).passage_ids.flatMap((id) => {
            const s = spec[id];
            if (!s) return [];
            const o = typeof s === "string" ? { kind: s } : s;
            return passageClass(id, { kind: o.kind, heading_level: o.kind === "heading" ? (("level" in o && o.level) || 1) : null, parent: ("parent" in o && o.parent) || null, mandatory_level: "mandatory" });
          }),
        ),
      "AI-TASK-037": (input: unknown) => ({
        status: "ok",
        failure: null,
        result: {
          passages: (input as { passage_ids: string[] }).passage_ids.map((id) => {
            const s = spec[id];
            const o = typeof s === "string" ? { kind: s } : (s ?? { kind: "boilerplate" as Kind });
            const k = ("second" in o && o.second) || o.kind;
            return { id, kind: k === "heading" ? "boilerplate" : k };
          }),
        },
      }),
      "AI-TASK-005": { status: "ok", failure: null, result: { gates: [] } },
    },
  });

const rowsOf = (db: Db, rfp_id: string) => db.select().from(requirements).where(eq(requirements.rfp_id, rfp_id)).orderBy(asc(requirements.ordinal)).all();
const live = (db: Db, rfp_id: string) => rowsOf(db, rfp_id).filter((r) => r.status !== "not_applicable");
const shape = (db: Db, rfp_id: string) => live(db, rfp_id).map((r) => [r.kind, r.requirement_text]);
const nikki: Principal = { person_id: "p-nikki", actor_id: "nikki.parker", role: "writer", via: "button", correlation_id: "c-page" };

const SERVICE: Para = ["Service Availability:", " Is there a required timeframe and any pre-work? Please explain."];

describe("titleSplit (D-427)", () => {
  it("cuts a short bold title from the words after it, without its colon", () => {
    expect(titleSplit("Service Availability:", "Service Availability: Is there a required timeframe?")).toEqual({ title: "Service Availability", rest: "Is there a required timeframe?" });
    expect(titleSplit("Price", "Price What percent will you charge?")).toEqual({ title: "Price", rest: "What percent will you charge?" });
  });

  it("leaves labels, whole sentences, numbers, long runs and a title nothing follows", () => {
    for (const lead of ["Note:", "NOTE:", "Important:", "Option 2:", "Vendor Response:", "Response:", "Required:", "Mandatory:", "Question 3:", "Warning:", "Tip:", "Example:"])
      expect(titleSplit(lead, `${lead} Describe the plan.`), lead).toBeNull();
    expect(titleSplit("Do you agree?", "Do you agree? If not, explain.")).toBeNull();
    expect(titleSplit("The Contractor shall comply.", "The Contractor shall comply. Describe how.")).toBeNull();
    expect(titleSplit("One two three four five six seven eight nine:", "One two three four five six seven eight nine: Describe.")).toBeNull();
    expect(titleSplit("3.", "3. Describe.")).toBeNull();
    expect(titleSplit("B)", "B) Describe.")).toBeNull();
    expect(titleSplit("Price:", "Price:")).toBeNull();
    expect(titleSplit(undefined, "Price: What percent?")).toBeNull();
    expect(titleSplit("Cost:", "Price: What percent?")).toBeNull();
  });

  it("knows a heading and the question cut from the same passage", () => {
    expect(isTitlePair({ kind: "heading", passage_ids: ["a"] }, { kind: "question", passage_ids: ["a"] })).toBe(true);
    expect(isTitlePair({ kind: "heading", passage_ids: ["a"] }, { kind: "question", passage_ids: ["b"] })).toBe(false);
    expect(isTitlePair({ kind: "heading", passage_ids: [] }, { kind: "question", passage_ids: [] })).toBe(false);
    expect(isTitlePair({ kind: "question", passage_ids: ["a"] }, { kind: "question", passage_ids: ["a"] })).toBe(false);
  });
});

describe("Word bold titles (D-427)", () => {
  it("keeps a bold run at the start of a paragraph that has words after it", () => {
    expect(htmlLead("<strong>Service Dates:</strong> Is Contractor able to provide service?")).toBe("Service Dates:");
    expect(htmlLead("<b>Service Dates:</b> Is Contractor able to provide service?")).toBe("Service Dates:");
    expect(htmlLead("<strong>All bold</strong>")).toBeUndefined();
    expect(htmlLead("Plain <strong>later</strong> words")).toBeUndefined();
    const xml = '<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>Price:</w:t></w:r><w:r><w:t xml:space="preserve"> What percent?</w:t></w:r></w:p>';
    expect(xmlLead(xml)).toBe("Price:");
    expect(xmlLead('<w:p><w:r><w:rPr><w:b w:val="0"/></w:rPr><w:t>Price:</w:t></w:r><w:r><w:t> What?</w:t></w:r></w:p>')).toBeUndefined();
  });
});

describe("the read (D-427)", () => {
  it("writes the title as a heading row above the question, both from the one passage, as the read's rows", async () => {
    const { db, rfp_id } = await setup([SERVICE, "Describe your staffing."]);
    const r = await decomposeRequirements(db, reads({ P1: "question", P2: "question" }), rfp_id, "c1");
    expect(r.by_kind).toEqual({ heading: 1, question: 2 });
    const [h, q, s] = rowsOf(db, rfp_id);
    expect([h.kind, h.requirement_text, h.heading_level, h.mandatory_level]).toEqual(["heading", "Service Availability", 1, "informational"]);
    expect([q.kind, q.requirement_text, q.mandatory_level, q.parent_requirement_id]).toEqual(["question", "Is there a required timeframe and any pre-work? Please explain.", "mandatory", null]);
    // The question keeps the heading's section, as a person's Split does (scoring weight and the drafter read the parent).
    expect(q.parent_requirement_id).toBe(h.parent_requirement_id);
    expect(h.passage_ids).toEqual(q.passage_ids);
    expect(s.requirement_text).toBe("Describe your staffing.");
    // Not a person's Split: nobody confirmed it, and both reads agreed.
    for (const x of [h, q]) expect([x.status, x.second_read_kind]).toEqual(["unreviewed", null]);
    expect(new Set(rowsOf(db, rfp_id).map((x) => x.ordinal)).size).toBe(3);
    const [e] = db.select().from(workflow_events).where(eq(workflow_events.event_type, "requirement.added")).all();
    expect(e).toMatchObject({ actor_type: "system", related_object_id: h.requirement_id, reason: "Signet cut the bold title into its own row.", metadata: { cut_title: true } });
    expect(e.correlation_id).not.toBe("c1");
  });

  it("puts the heading one level below the heading above it, and no deeper than 4", async () => {
    const { db, rfp_id } = await setup(["SCOPE", SERVICE, "DEEP", ["Price:", " What percent will you charge?"]]);
    await decomposeRequirements(db, reads({ P1: { kind: "heading", level: 2 }, P2: { kind: "question", parent: "P1" }, P3: { kind: "heading", level: 4 }, P4: { kind: "question", parent: "P3" } }), rfp_id, "c1");
    expect(live(db, rfp_id).map((r) => [r.requirement_text, r.heading_level])).toEqual([
      ["SCOPE", 2],
      ["Service Availability", 3],
      ["Is there a required timeframe and any pre-work? Please explain.", null],
      ["DEEP", 4],
      ["Price", 4],
      ["What percent will you charge?", null],
    ]);
  });

  it("leaves an instruction, a passage the reads disagree on, and words that are not bold as one row", async () => {
    const { db, rfp_id } = await setup([["Due date:", " Quotes are due November 13."], SERVICE, "Service Dates: Is Contractor able to provide service?"]);
    await decomposeRequirements(db, reads({ P1: "instruction", P2: { kind: "question", second: "instruction" }, P3: "question" }), rfp_id, "c1");
    expect(shape(db, rfp_id)).toEqual([
      ["instruction", "Due date: Quotes are due November 13."],
      ["question", "Service Availability: Is there a required timeframe and any pre-work? Please explain."],
      ["question", "Service Dates: Is Contractor able to provide service?"],
    ]);
  });

  it("Read again cuts it once: an untouched pair is read anew, a person's own heading is never doubled", async () => {
    const { db, rfp_id } = await setup([SERVICE]);
    const gw = reads({ P1: "question" });
    await decomposeRequirements(db, gw, rfp_id, "c1");
    await rereadRequirements(db, gw, rfp_id, "c2", "nikki.parker");
    expect(shape(db, rfp_id)).toEqual([
      ["heading", "Service Availability"],
      ["question", "Is there a required timeframe and any pre-work? Please explain."],
    ]);
  });

  it("keeps Nikki's hand split on Read again, with one heading (the Corvallis lists)", async () => {
    const { db, rfp_id } = await setup([SERVICE]);
    // Before D-427 the read wrote one row; Nikki split it.
    const gw = reads({ P1: "question" });
    await decomposeRequirements(db, gw, rfp_id, "c1");
    const pair = live(db, rfp_id);
    for (const r of pair) db.delete(requirements).where(eq(requirements.requirement_id, r.requirement_id)).run();
    const one = db
      .insert(requirements)
      .values({ ...pair[1], requirement_id: undefined, requirement_text: `Service Availability: ${pair[1].requirement_text}`, normalized_requirement: `Service Availability: ${pair[1].requirement_text}`, parent_requirement_id: null })
      .returning()
      .get();
    expect(splitRow(db, { rfp_id, requirement_id: one.requirement_id, at: "Service Availability: ".length, first_kind: "heading", first_level: 2, second_kind: "question", actor_id: "nikki.parker" }).ok).toBe(true);
    await rereadRequirements(db, gw, rfp_id, "c2", "nikki.parker");
    expect(live(db, rfp_id).filter((r) => r.kind === "heading")).toHaveLength(1);
    expect(live(db, rfp_id)).toHaveLength(2);
  });

  it("keeps the heading when a person changed only the question, and does not cut again after a Join", async () => {
    const { db, rfp_id } = await setup([SERVICE]);
    const gw = reads({ P1: "question" });
    await decomposeRequirements(db, gw, rfp_id, "c1");
    const [, q] = live(db, rfp_id);
    editRequirement(db, { rfp_id, requirement_id: q.requirement_id, actor_id: "nikki.parker", text: "Is there a required timeframe?", kind: "question", mandatory_level: "mandatory" });
    await rereadRequirements(db, gw, rfp_id, "c2", "nikki.parker");
    expect(shape(db, rfp_id)).toEqual([
      ["heading", "Service Availability"],
      ["question", "Is there a required timeframe?"],
    ]);
    const [h] = live(db, rfp_id);
    expect(joinRows(db, { rfp_id, requirement_ids: [h.requirement_id, q.requirement_id], actor_id: "nikki.parker" }).ok).toBe(true);
    await rereadRequirements(db, gw, rfp_id, "c3", "nikki.parker");
    expect(shape(db, rfp_id)).toEqual([["question", "Service Availability: Is there a required timeframe?"]]);
  });
});

describe("Join puts the heading back (D-427)", () => {
  it("into the question row, which keeps its id, its answer and a person's edit; Undo puts both back", async () => {
    const { db, rfp_id } = await setup([SERVICE]);
    await decomposeRequirements(db, reads({ P1: "question" }), rfp_id, "c1");
    const [h, q] = live(db, rfp_id);
    editRequirement(db, { rfp_id, requirement_id: q.requirement_id, actor_id: "nikki.parker", text: "Is there a required timeframe?", kind: "question", mandatory_level: "mandatory" });
    db.insert(response_items).values({ rfp_id, requirement_id: q.requirement_id, response_text: "Thirty days." }).run();
    const plan = planJoin(db, { rfp_id, requirement_ids: [h.requirement_id, q.requirement_id] });
    expect(typeof plan === "string" ? plan : plan.into.requirement_id).toBe(q.requirement_id);
    const j = joinWithNext(db, { rfp_id, requirement_id: h.requirement_id, next_id: q.requirement_id, actor_id: "nikki.parker" });
    expect(j.ok).toBe(true);
    const [row] = live(db, rfp_id);
    expect([row.requirement_id, row.kind, row.requirement_text]).toEqual([q.requirement_id, "question", "Service Availability: Is there a required timeframe?"]);
    expect(db.select().from(response_items).all()[0].requirement_id).toBe(q.requirement_id);
    expect(unjoinRows(db, nikki, { rfp_id, batch: j.batch! }).ok).toBe(true);
    expect(shape(db, rfp_id)).toEqual([
      ["heading", "Service Availability"],
      ["question", "Is there a required timeframe?"],
    ]);
  });

  it("puts a question a person moved under the heading back in the heading's section, and Undo puts it back under", async () => {
    const { db, rfp_id } = await setup(["SCOPE", SERVICE]);
    await decomposeRequirements(db, reads({ P1: "heading", P2: { kind: "question", parent: "P1" } }), rfp_id, "c1");
    const [scope, h, q] = live(db, rfp_id);
    expect(h.parent_requirement_id).toBe(scope.requirement_id);
    db.update(requirements).set({ parent_requirement_id: h.requirement_id }).where(eq(requirements.requirement_id, q.requirement_id)).run();
    const j = joinRows(db, { rfp_id, requirement_ids: [h.requirement_id, q.requirement_id], actor_id: "nikki.parker" });
    expect(j.ok).toBe(true);
    expect(live(db, rfp_id).find((r) => r.requirement_id === q.requirement_id)?.parent_requirement_id).toBe(scope.requirement_id);
    expect(unjoinRows(db, nikki, { rfp_id, batch: j.batch! }).ok).toBe(true);
    expect(live(db, rfp_id).find((r) => r.requirement_id === q.requirement_id)?.parent_requirement_id).toBe(h.requirement_id);
  });

  it("is offered by Ask's preview as the page does it, and joins a heading whose section went to an expert too (D-569)", async () => {
    const { db, rfp_id } = await setup([SERVICE]);
    await decomposeRequirements(db, reads({ P1: "question" }), rfp_id, "c1");
    const [h, q] = live(db, rfp_id);
    expect(JSON.stringify(joinPreview(db, { rfp_id, requirement_id: h.requirement_id, next_id: q.requirement_id }))).toContain("Service Availability: Is there a required timeframe");
    const person = db.insert(people).values({ name: "Lisa Reese" }).returning().get();
    const doc = db.insert(expert_documents).values({ rfp_id, person_id: person.person_id, heading_requirement_id: h.requirement_id, title: "Service Availability", mode: "items", created_by: "nikki.parker" }).returning().get();
    const j = joinWithNext(db, { rfp_id, requirement_id: h.requirement_id, next_id: q.requirement_id, actor_id: "nikki.parker" });
    expect(j).toMatchObject({ ok: true, requirement_id: q.requirement_id });
    expect(live(db, rfp_id).map((r) => r.requirement_text)).toEqual([expect.stringContaining("Service Availability: Is there a required timeframe")]);
    // With no heading above, the expert keeps the one question they were sent.
    expect(db.select().from(expert_documents).where(eq(expert_documents.expert_document_id, doc.expert_document_id)).get()?.heading_requirement_id).toBe(q.requirement_id);
  });

  it("joins any other heading as any rows do, into the question, which stays a question (D-569)", async () => {
    const { db, rfp_id } = await setup(["SCOPE", "Describe your approach."]);
    await decomposeRequirements(db, reads({ P1: "heading", P2: "question" }), rfp_id, "c1");
    const [h, q] = live(db, rfp_id);
    expect(planJoin(db, { rfp_id, requirement_ids: [h.requirement_id, q.requirement_id] })).toMatchObject({ into: { requirement_id: q.requirement_id, kind: "question" } });
  });
});

describe("titleSplit: a title in capitals", () => {
  it("keeps a numbered condition whole when its title is in capitals (FAU)", () => {
    expect(titleSplit("CONFLICTS OF INTEREST:", "CONFLICTS OF INTEREST: All individuals participating in this procurement are bound.")).toBeNull();
  });
  it("still cuts a title in ordinary case (Corvallis)", () => {
    expect(titleSplit("Service Availability:", "Service Availability: Is there a required timeframe?")).toEqual({ title: "Service Availability", rest: "Is there a required timeframe?" });
  });
  it("still cuts a short acronym title such as SLA", () => {
    expect(titleSplit("SLA:", "SLA: Describe your service levels.")).toEqual({ title: "SLA", rest: "Describe your service levels." });
  });
});

describe("review fixes (D-427)", () => {
  it("leaves a colon or dash written after the bold words out of the question", () => {
    expect(titleSplit("Price", "Price: What percent will you charge?")).toEqual({ title: "Price", rest: "What percent will you charge?" });
    expect(titleSplit("Price", "Price – What percent will you charge?")).toEqual({ title: "Price", rest: "What percent will you charge?" });
  });

  it("cuts a title each time it is written, so a repeated title over a second question is not left in its words", async () => {
    const PRICE: Para = ["Price:", " What percent will you charge?"];
    const { db, rfp_id } = await setup([PRICE, ["Price:", " What is your hourly rate?"]]);
    await decomposeRequirements(db, reads({ P1: "question", P2: "question" }), rfp_id, "c1");
    expect(shape(db, rfp_id)).toEqual([
      ["heading", "Price"],
      ["question", "What percent will you charge?"],
      ["heading", "Price"],
      ["question", "What is your hourly rate?"],
    ]);
  });

  it("still reads a lead-in above a question whose title was cut", async () => {
    const { db, rfp_id } = await setup(["The Contractor shall:", SERVICE]);
    await decomposeRequirements(db, reads({ P1: "boilerplate", P2: "question" }), rfp_id, "c1");
    expect(live(db, rfp_id).map((r) => r.kind)).toEqual(["lead_in", "heading", "question"]);
  });

  it("joins a heading back in while a person moved other rows under it: they go under the heading that holds them after (D-569)", async () => {
    const { db, rfp_id } = await setup([SERVICE, "Describe your staffing."]);
    await decomposeRequirements(db, reads({ P1: "question", P2: "question" }), rfp_id, "c1");
    const [h, q, other] = live(db, rfp_id);
    db.update(requirements).set({ parent_requirement_id: h.requirement_id }).where(eq(requirements.requirement_id, other.requirement_id)).run();
    const plan = planJoin(db, { rfp_id, requirement_ids: [h.requirement_id, q.requirement_id] });
    expect(plan).toMatchObject({ into: { requirement_id: q.requirement_id }, text: expect.stringContaining("Service Availability: Is there") });
    // No heading is left above them, so they stand at the top level.
    expect(typeof plan !== "string" && plan.children?.get(other.requirement_id)).toBeNull();
  });
});

describe("runInTitle (Fix 2)", () => {
  it("takes the bold run-in title first, then a title alone on the first line, and never a scanned page's", () => {
    expect(runInTitle({ lead: "Price:", title_line: "Other" })).toBe("Price:");
    expect(runInTitle({ title_line: "Legal Collections and Post-Judgment Services" })).toBe("Legal Collections and Post-Judgment Services");
    expect(runInTitle({ title_line: "Legal Collections", ocr: { source: "picture", confidence: 90 } as never })).toBeUndefined();
    expect(runInTitle(null)).toBeUndefined();
  });

  it("cuts a title on its own line from the question below it (Oakland)", () => {
    const title = "Legal Collections and Post-Judgment Services";
    expect(titleSplit(title, `${title} Describe the criteria for recommending legal action.`)).toEqual({ title, rest: "Describe the criteria for recommending legal action." });
  });
});

describe("the proposal reader (Fix 2)", () => {
  it("shows a passage the same with or without a title on its own line", () => {
    const p = { shape: "paragraph", text: "Legal Collections Describe the plan.", label: null, body_start: 0, page: 1, page_end: null, locator: "page 1", anchor: [], style: { font: "Arial", size: 9 }, chars: 30 } as unknown as Passage;
    const withTitle = { ...p, style: { ...p.style, title_line: "Legal Collections" } };
    expect(proposalBlocks([withTitle]).blocks.map(shownBlock)).toEqual(proposalBlocks([p]).blocks.map(shownBlock));
  });
});
