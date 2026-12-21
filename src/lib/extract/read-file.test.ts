import { asc, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { AiGateway, AiTask } from "@/lib/ai-gateway/contracts";
import { openDb, type Db } from "@/lib/domain/db";
import { document_chunks, package_items, portal_checklists, requirement_reads, requirements, response_items, rfp_opportunities, source_references } from "@/lib/domain/schema";
import { dropAddendumAnswer, openAddendumAnswers } from "@/lib/rfp/addendum-answers";
import { confirmList, listStates } from "./list-confirm";
import { readFilePlan, readOneFile } from "./read-file";
import { rereadRequirements } from "./reread";
import { fileReadOf, rowsFromFile } from "./sources";
import { classified, passageClass } from "./stub-gateway";

const NIKKI = "nikki.parker";

function setup() {
  const db = openDb(":memory:");
  const rfp = db
    .insert(rfp_opportunities)
    .values({ rfp_name: "FAU", issuer_name: "Florida Atlantic University", package_completeness_state: "complete_attested", lifecycle_state: "package_ready" })
    .returning()
    .get();
  db.insert(portal_checklists).values({ rfp_id: rfp.rfp_id, package_complete: true, attested_by: NIKKI }).run();
  return { db, rfp_id: rfp.rfp_id };
}

function addFile(db: Db, rfp_id: string, name: string, opts: { document_type?: string; requirements_source?: boolean | null; version_status?: "current" | "reference"; text?: string; supersedes?: string; extracted?: boolean } = {}) {
  const id = db
    .insert(package_items)
    .values({
      rfp_id,
      source_type: "manual_upload",
      original_filename: name,
      normalized_display_name: name,
      captured_by: NIKKI,
      storage_reference: `unused/${name}`,
      document_type: opts.document_type ?? "unknown",
      version_status: opts.version_status ?? "current",
      requirements_source: opts.requirements_source ?? null,
      supersedes_package_item_id: opts.supersedes ?? null,
      // Text already stored; a re-read would extract it again from a real file, which these rows don't have.
      text_extracted_at: opts.extracted === false ? null : "2026-10-01T12:00:00.000Z",
    })
    .returning()
    .get().package_item_id;
  const text = opts.text ?? `${name}: 1.1 Describe your approach.`;
  db.insert(document_chunks).values({ package_item_id: id, rfp_id, ordinal: 0, locator_type: "page", locator_value: "2", text, char_count: text.length }).run();
  return id;
}

/** A requirement row, cited from the file when one is named. */
function addRow(db: Db, rfp_id: string, text: string, from: string | null, ordinal: number) {
  const refs = from
    ? [db.insert(source_references).values({ source_object_type: "package_item", source_object_id: from, locator_type: "page", locator_value: "page 1", captured_by: "t" }).returning().get().source_reference_id]
    : [];
  return db
    .insert(requirements)
    .values({ rfp_id, ordinal, requirement_text: text, normalized_requirement: text.toLowerCase(), category: "experience", kind: "question", source_reference_ids: refs, created_at: "2026-10-01T12:00:00.000Z" })
    .returning()
    .get().requirement_id;
}

/** The decomposer returns the given rows; the answer reader returns the given answers. Records what each was shown. */
function gatewayOf(opts: { rows?: string[]; answers?: unknown[] }): AiGateway & { shown: string[] } {
  const g = {
    shown: [] as string[],
    async generate<I, O>(task: AiTask<I, O>, input: I) {
      const doc = (input as { documents?: Array<{ text: string }>; document?: { text: string } }).documents?.[0] ?? (input as { document?: { text: string } }).document;
      // The requirements read (AI-TASK-036) names its file; its second read (037) is shown as "?".
      const passageRead = input as { file?: { name: string }; passage_ids?: string[] };
      g.shown.push(task.id === "AI-TASK-036" ? passageRead.file!.name : (doc?.text.match(/(\S+\.(?:pdf|docx|xlsx))/)?.[1] ?? "?"));
      // Every passage is a question when the test wants rows; when it wants none, the read answers nothing.
      const ids = opts.rows?.length ? passageRead.passage_ids! : [];
      const result = task.id === "AI-TASK-036"
        ? classified(ids.map((id) => passageClass(id))).result
        : task.id === "AI-TASK-037"
          ? { passages: ids.map((id) => ({ id, kind: "question" })) }
          : task.id === "AI-TASK-004"
        ? {
            requirements: (opts.rows ?? []).map((text, i) => ({
              temp_id: `R-${i}`, parent_temp_id: null, requirement_text: text, normalized_requirement: text.toLowerCase(), category: "experience", kind: "question", mandatory_level: "mandatory",
              response_type: "narrative", character_limit: null, page_limit: null, evaluation_weight: null, source_label: null, citations: [],
            })),
            required_artifacts: [],
          }
        : task.id === "AI-TASK-005"
          ? { gates: [] }
          : { answers: opts.answers ?? [] };
      return { ai_run_id: `stub-${g.shown.length}`, output: { status: "ok", failure: null, result } as O, provenance: { task_id: task.id } as never, usage: { input_tokens: 1, output_tokens: 1, cost_usd: 0.001, latency_ms: 1 } };
    },
    async judge() {
      throw new Error("no judge here");
    },
  };
  return g as AiGateway & { shown: string[] };
}

const texts = (db: Db) => db.select({ t: requirements.requirement_text }).from(requirements).orderBy(asc(requirements.ordinal)).all().map((r) => r.t);

describe("what Read this file does for a file", () => {
  it("reads an addendum as an addendum, even one marked Read, and a Read file for requirements", () => {
    const { db, rfp_id } = setup();
    const qa = addFile(db, rfp_id, "FAU Q&A.xlsx", { document_type: "addendum", requirements_source: true });
    const rfp = addFile(db, rfp_id, "FAU RFP.pdf", { document_type: "solicitation" });
    expect(fileReadOf(db, rfp_id, qa)).toEqual({ kind: "addendum" });
    expect(fileReadOf(db, rfp_id, rfp)).toEqual({ kind: "requirements" });
  });

  it("refuses a file that isn't read for requirements, a reference file, a replaced copy, one without text and one that isn't there", () => {
    const { db, rfp_id } = setup();
    // Item 4 S1: a terms file nobody answered is read now; a price form that is not a workbook is not.
    expect(fileReadOf(db, rfp_id, addFile(db, rfp_id, "Terms.pdf", { document_type: "terms" }))).toEqual({ kind: "requirements" });
    const terms = addFile(db, rfp_id, "Price form.pdf", { document_type: "pricing_form" });
    const notRead = addFile(db, rfp_id, "Pricing.xlsx", { document_type: "questionnaire", requirements_source: false });
    const ref = addFile(db, rfp_id, "Last bid.pdf", { version_status: "reference", requirements_source: true });
    const old = addFile(db, rfp_id, "RFP v1.pdf", { document_type: "solicitation" });
    addFile(db, rfp_id, "RFP v2.pdf", { document_type: "solicitation", supersedes: old });
    const raw = db.insert(package_items).values({ rfp_id, source_type: "manual_upload", original_filename: "New.pdf", normalized_display_name: "New.pdf", captured_by: NIKKI, storage_reference: "x", document_type: "solicitation" }).returning().get().package_item_id;
    for (const id of [terms, notRead, ref, old, raw, "nope"]) expect(fileReadOf(db, rfp_id, id).refusal, id).toBeTruthy();
    expect(fileReadOf(db, rfp_id, terms).refusal).toContain("Mark it Read first");
  });

  it("waits on the RFP having been read at all", () => {
    const { db, rfp_id } = setup();
    const id = addFile(db, rfp_id, "FAU RFP.pdf", { document_type: "solicitation" });
    expect(readFilePlan(db, rfp_id, id)).toEqual({ refusal: "Nothing has been read yet. Read the files on Files first." });
  });
});

describe("rowsFromFile", () => {
  it("lists the live rows cited only from that file", () => {
    const { db, rfp_id } = setup();
    const a = addFile(db, rfp_id, "A.docx", { document_type: "solicitation" });
    const b = addFile(db, rfp_id, "B.xlsx", { document_type: "questionnaire" });
    const fromA = addRow(db, rfp_id, "From A", a, 0);
    addRow(db, rfp_id, "From B", b, 1);
    addRow(db, rfp_id, "Confirm your insurance coverage", null, 2);
    expect(rowsFromFile(db, rfp_id, a)).toEqual([fromA]);
  });
});

describe("rereadRequirements for one file", () => {
  it("reads only that file and replaces only its untouched rows", async () => {
    const { db, rfp_id } = setup();
    const a = addFile(db, rfp_id, "A.docx", { document_type: "solicitation", extracted: false, text: "1.1 Describe your new approach to the work" });
    const b = addFile(db, rfp_id, "B.xlsx", { document_type: "questionnaire", extracted: false });
    addRow(db, rfp_id, "Describe your old approach to the work", a, 0);
    const worked = addRow(db, rfp_id, "Describe your staffing plan for the work", a, 1);
    addRow(db, rfp_id, "Describe your quality program for the work", b, 2);
    addRow(db, rfp_id, "Confirm your insurance coverage", null, 3);
    // A person's draft holds its row (D-521: Signet's untouched one would move to the new row instead).
    db.insert(response_items).values({ rfp_id, requirement_id: worked, response_text: "Draft.", edited_by: "joana" }).run();

    const gateway = gatewayOf({ rows: ["Describe your new approach to the work"] });
    const r = await rereadRequirements(db, gateway, rfp_id, "c1", NIKKI, { file: a });
    expect(gateway.shown.filter((s) => s !== "?")).toEqual(["A.docx"]);
    expect(texts(db).sort()).toEqual(["Confirm your insurance coverage", "Describe your new approach to the work", "Describe your quality program for the work", "Describe your staffing plan for the work"]);
    expect(r).toMatchObject({ replaced: 1, kept: 3, written: 1 });
  });

  it("leaves the rows as they were when the file's read finds nothing", async () => {
    const { db, rfp_id } = setup();
    const a = addFile(db, rfp_id, "A.docx", { document_type: "solicitation", extracted: false });
    addRow(db, rfp_id, "Describe your old approach to the work", a, 0);
    await expect(rereadRequirements(db, gatewayOf({ rows: [] }), rfp_id, "c1", NIKKI, { file: a })).rejects.toThrow(/no requirements in this file/);
    expect(texts(db)).toEqual(["Describe your old approach to the work"]);
  });

  it("keeps the file's confirmed list standing when its read fails (D-196)", async () => {
    const { db, rfp_id } = setup();
    const a = addFile(db, rfp_id, "A.docx", { document_type: "solicitation", extracted: false });
    addRow(db, rfp_id, "Describe your old approach to the work", a, 0);
    db.insert(requirement_reads).values({ rfp_id, package_item_id: a, correlation_id: "c0", passage_count: 1, accounted: 1, complete: true, read_at: "2026-10-01T12:00:00.000Z" }).run();
    expect(confirmList(db, { rfp_id, package_item_id: a, actor_id: NIKKI }).ok).toBe(true);
    await expect(rereadRequirements(db, gatewayOf({ rows: [] }), rfp_id, "c1", NIKKI, { file: a })).rejects.toThrow(/no requirements in this file/);
    expect(listStates(db, rfp_id)[0]).toMatchObject({ confirmed: { by: NIKKI }, earlier: null });
  });
});

const ADDENDUM = "Addendum 3: Responses to bidder questions. Q1: How many accounts are placed each month? A1: About 4,000 accounts are placed each month.";
const volume = { question: "How many accounts are placed each month?", answer: "About 4,000 accounts are placed each month.", locator: "2", quote: "About 4,000 accounts are placed each month.", answers_logged: null, about: null };

describe("readOneFile on an addendum", () => {
  it("reads the buyer's answers again without touching the requirements, and a dropped answer stays dropped", async () => {
    const { db, rfp_id } = setup();
    const rfp = addFile(db, rfp_id, "FAU RFP.pdf", { document_type: "solicitation" });
    addRow(db, rfp_id, "Describe your approach.", rfp, 0);
    const qa = addFile(db, rfp_id, "FAU Q&A.xlsx", { document_type: "addendum", requirements_source: false, text: ADDENDUM });

    const gateway = gatewayOf({ answers: [volume] });
    expect(await readOneFile(db, gateway, rfp_id, qa, "c1", NIKKI)).toBe("Read FAU Q&A.xlsx as an addendum: 1 answer from the buyer waiting on Q&A.");
    expect(gateway.shown).toEqual(["?"]);
    expect(texts(db)).toEqual(["Describe your approach."]);

    // A person drops it; reading the file again finds it again and leaves it dropped.
    const [answer] = openAddendumAnswers(db, rfp_id);
    expect(dropAddendumAnswer(db, { rfp_id, key: answer.key, actor_id: NIKKI }).ok).toBe(true);
    expect(await readOneFile(db, gatewayOf({ answers: [volume] }), rfp_id, qa, "c2", NIKKI)).toContain("no buyer answers or new questions");
    expect(openAddendumAnswers(db, rfp_id)).toEqual([]);
  });

  it("says so when the file holds no questions and answers", async () => {
    const { db, rfp_id } = setup();
    const rfp = addFile(db, rfp_id, "FAU RFP.pdf", { document_type: "solicitation" });
    addRow(db, rfp_id, "Describe your approach.", rfp, 0);
    const dates = addFile(db, rfp_id, "Addendum 4.pdf", { document_type: "addendum", text: "The submission deadline moves to October 3." });
    const gateway = gatewayOf({});
    expect(await readOneFile(db, gateway, rfp_id, dates, "c1", NIKKI)).toContain("no buyer answers or new questions");
    expect(db.select().from(requirements).where(eq(requirements.rfp_id, rfp_id)).all()).toHaveLength(1);
  });
});
