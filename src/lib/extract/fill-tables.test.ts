import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { asc, eq } from "drizzle-orm";
import { Document, Packer, Paragraph, Table, TableCell, TableRow, TextRun } from "docx";
import { afterAll, describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import { package_items, people, portal_checklists, requirement_reads, requirements, rfp_opportunities } from "@/lib/domain/schema";
import { editRequirement } from "./edit";
import { hasPlacesToFill, namesTable, tableNumber } from "./fill-tables";
import { rereadRequirements } from "./reread";
import { decomposeRequirements } from "./requirements";
import { classified, createExtractStubGateway, passageClass } from "./stub-gateway";

/** D-651: a table the buyer wants filled in is one question that holds the whole table; other tables stay as they are read. */

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "fill-tables-"));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

type Part = string | string[][];

/** A Word file: a string is a paragraph, rows are a table whose first row is marked as its header. */
async function setup(parts: Part[]) {
  const db = openDb(":memory:");
  const { rfp_id } = db.insert(rfp_opportunities).values({ rfp_name: "Toll services", issuer_name: "Agency", package_completeness_state: "complete_attested", lifecycle_state: "drafting" }).returning().get();
  db.insert(portal_checklists).values({ rfp_id, package_complete: true, attested_by: "lee.writer" }).run();
  const table = (rows: string[][]) =>
    new Table({ rows: rows.map((r, k) => new TableRow({ ...(k === 0 ? { tableHeader: true } : {}), children: r.map((c) => new TableCell({ children: [new Paragraph({ children: [new TextRun(c)] })] })) })) });
  const file = path.join(tmp, `${rfp_id}.docx`);
  fs.writeFileSync(file, await Packer.toBuffer(new Document({ sections: [{ children: parts.map((p) => (typeof p === "string" ? new Paragraph(p) : table(p))) }] })));
  db.insert(package_items)
    .values({ rfp_id, source_type: "portal_download", original_filename: "RFP.docx", normalized_display_name: "RFP", captured_by: "t", storage_reference: file, mime_type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", document_type: "solicitation" })
    .run();
  return { db, rfp_id };
}

type Said = Record<string, Record<string, unknown> & { kind?: string }>;
/** Both reads agree; a passage not named is boilerplate. */
const reads = (said: Said) =>
  createExtractStubGateway({
    outputs: {
      "AI-TASK-036": (input: unknown) => classified((input as { passage_ids: string[] }).passage_ids.map((id) => passageClass(id, { kind: "boilerplate", mandatory_level: "informational", ...said[id] }))),
      "AI-TASK-005": { status: "ok", failure: null, result: { gates: [] } },
    },
  });

const rowsOf = (db: Db, rfp_id: string) => db.select().from(requirements).where(eq(requirements.rfp_id, rfp_id)).orderBy(asc(requirements.ordinal)).all().filter((r) => r.status !== "not_applicable");
const HEADER = ["KPI name", "Description", "Required performance", "Proposer performance"];
const BLANK = ["", "", "", ""];
const WHOLE = "| KPI name | Description | Required performance | Proposer performance |\n|---|---|---|---|\n|  |  |  |  |\n|  |  |  |  |";

describe("a table to fill in (D-651)", () => {
  it("is one question with its title, its header and its blank rows, answered in the response", async () => {
    const { db, rfp_id } = await setup(["Describe your approach to KPIs.", "Table 1-5: KPI Comparison Template", [HEADER, BLANK, BLANK], "Describe your staffing."]);
    await decomposeRequirements(db, reads({ P1: { kind: "question" }, P2: { kind: "question", response_type: "form" }, P4: { kind: "question" } }), rfp_id, "c");
    const rows = rowsOf(db, rfp_id);
    expect(rows.map((r) => [r.kind, r.requirement_text])).toEqual([
      ["question", "Describe your approach to KPIs."],
      ["question", `Table 1-5: KPI Comparison Template\n${WHOLE}`],
      ["question", "Describe your staffing."],
    ]);
    // A "form" answer type would send it to the buyer's own form and leave it out of drafting.
    expect(rows[1]).toMatchObject({ response_type: "narrative", second_read_kind: null });
    expect(rows[1].passage_ids).toHaveLength(2);
    expect(db.select().from(requirement_reads).get()).toMatchObject({ complete: true, unaccounted_ids: [] });
  });

  it("is found by the words that ask for it, near it or by its number", async () => {
    const near = await setup(["Complete the following table for each reference.", [["Client", "Contact", "Phone"], ["", "", ""]]]);
    await decomposeRequirements(near.db, reads({ P1: { kind: "instruction" } }), near.rfp_id, "c");
    expect(rowsOf(near.db, near.rfp_id).at(-1)).toMatchObject({ kind: "question", requirement_text: "| Client | Contact | Phone |\n|---|---|---|\n|  |  |  |" });

    const named = await setup(["Provide your results in Table 2-1.", "Table 2-10 lists the holidays TSI must use.", "The agency reviews results every year.", "Table 2-1: Results", [["Measure", "Result"], ["Calls answered", ""], ["Complaints", ""]]]);
    await decomposeRequirements(named.db, reads({ P1: { kind: "instruction" } }), named.rfp_id, "c");
    expect(rowsOf(named.db, named.rfp_id).at(-1)?.requirement_text).toBe("Table 2-1: Results\n| Measure | Result |\n|---|---|\n| Calls answered |  |\n| Complaints |  |");
  });

  it("stays rows when nothing asks for it, and when each row asks something of its own", async () => {
    const quiet = await setup(["The agency keeps a log.", [["Date", "Note"], ["", ""]]]);
    await decomposeRequirements(quiet.db, reads({}), quiet.rfp_id, "c");
    expect(rowsOf(quiet.db, quiet.rfp_id).map((r) => r.kind)).toEqual(["boilerplate", "boilerplate"]);

    const each = await setup(["Complete the table below.", [["Requirement", "Response"], ["The Contractor shall record all calls.", ""], ["Describe your disaster recovery plan.", ""]]]);
    await decomposeRequirements(each.db, reads({ P3: { kind: "question" }, P4: { kind: "question" } }), each.rfp_id, "c");
    expect(rowsOf(each.db, each.rfp_id).filter((r) => r.kind === "question").map((r) => r.requirement_text)).toEqual(["The Contractor shall record all calls.", "Describe your disaster recovery plan."]);
  });

  it.each([
    ["asks behind a number or a Please", ["Requirement", "Response"], ["1. Describe your disaster recovery plan.", "Please explain your quality program.", "(a) Provide your staffing plan."]],
    ["names a topic both reads call a question", ["Item", "Response"], ["Quality assurance program", "Disaster recovery plan", "Approach to complaint handling"]],
    ["numbers a capability to answer yes or no", ["No.", "Capability", "Comply (Y/N)"], ["1.1\tCall recording", "1.2\tScreen recording", "1.3\tSpeech analytics"]],
  ])("keeps one question a row when each row %s", async (_, header, labels) => {
    const rows = labels.map((l) => [...l.split("\t"), ""]);
    const { db, rfp_id } = await setup(["Complete the table below.", [header, ...rows]]);
    await decomposeRequirements(db, reads(Object.fromEntries(["P3", "P4", "P5"].map((id) => [id, { kind: "question" }]))), rfp_id, "c");
    expect(rowsOf(db, rfp_id).filter((r) => r.kind === "question")).toHaveLength(3);
  });

  // One line for each way a buyer numbers rows.
  it.each([
    ["1.", "2.", "3."],
    ["1", "2", "3"],
    ["1)", "2)", "3)"],
    ["1 -", "2 -", "3 -"],
    ["1.1", "1.2", "1.3"],
    ["1.1.", "1.2.", "1.3."],
    ["3.1.4", "3.1.5", "3.1.6"],
    ["1a.", "1b.", "1c."],
    ["(a)", "(b)", "(c)"],
    ["i.", "ii.", "iii."],
    ["Q1.", "Q2.", "Q3."],
    ["Q1", "Q2", "Q3"],
    ["Question 1:", "Question 2:", "Question 3:"],
    ["A.1", "A.2", "A.3"],
    ["REQ-001", "REQ-002", "REQ-003"],
    ["1. Please", "2. Please", "3. Please"],
  ])("keeps one question a row under a form's title when rows start %s, %s, %s", async (...numbers) => {
    const asks = ["Describe your recovery plan.", "Explain your quality program.", "Provide your staffing plan."];
    const { db, rfp_id } = await setup(["Table 2: Technical Response Form", [["Requirement", "Response"], ...asks.map((ask, k) => [`${numbers[k]} ${ask}`, ""])]]);
    // One read alone calls the rows questions, so only their words can keep them apart.
    const one = reads(Object.fromEntries(["P3", "P4", "P5"].map((id) => [id, { kind: "question" }])));
    const check = one.generate.bind(one);
    one.generate = async (task, input, opts) => {
      const run = await check(task, input, opts);
      if (task.id === "AI-TASK-037") for (const p of (run.output as { result: { passages: { kind: string }[] } }).result.passages) p.kind = "boilerplate";
      return run;
    };
    await decomposeRequirements(db, one, rfp_id, "c");
    expect(rowsOf(db, rfp_id).filter((r) => r.kind === "question")).toHaveLength(3);
  });

  it("is one question when its title says template, even if both reads call its rows questions", async () => {
    const { db, rfp_id } = await setup(["Table 1-5: KPI Comparison Template", [["KPI", "Target"], ["Calls answered", ""], ["Complaints", ""]]]);
    await decomposeRequirements(db, reads({ P3: { kind: "question" }, P4: { kind: "question" } }), rfp_id, "c");
    expect(rowsOf(db, rfp_id)).toHaveLength(1);
  });

  it("keeps topics both reads call questions apart under a form's title", async () => {
    const { db, rfp_id } = await setup(["Table 2: Technical Response Form", [["Item", "Response"], ["Quality program", ""], ["Recovery plan", ""]]]);
    await decomposeRequirements(db, reads({ P3: { kind: "question" }, P4: { kind: "question" } }), rfp_id, "c");
    expect(rowsOf(db, rfp_id).filter((r) => r.kind === "question")).toHaveLength(2);
  });

  it("is not asked for by words that only let the bidder use it", async () => {
    const { db, rfp_id } = await setup(["Contractors may use the following table of holidays.", [["Holiday", "Date", "Note"], ["New Year", "January 1", ""], ["Labor Day", "September 7", ""]]]);
    await decomposeRequirements(db, reads({}), rfp_id, "c");
    expect(rowsOf(db, rfp_id).map((r) => r.kind)).not.toContain("question");
  });

  it("keeps a title that heads more than its table as a heading, and still names the table", async () => {
    const { db, rfp_id } = await setup(["Exhibit F Key Personnel", [["Name", "Role"], ["", ""]], "Describe how you replace key staff."]);
    await decomposeRequirements(db, reads({ P1: { kind: "heading", heading_level: 1 }, P2: { kind: "question", response_type: "form", parent: "P1" }, P3: { kind: "question", parent: "P1" } }), rfp_id, "c");
    const [heading, table, after] = rowsOf(db, rfp_id);
    expect(heading).toMatchObject({ kind: "heading", requirement_text: "Exhibit F Key Personnel" });
    // The buyer's own exhibit goes back as that document, so its answer type stays.
    expect(table).toMatchObject({ kind: "question", response_type: "form", parent_requirement_id: heading.requirement_id });
    expect(table.requirement_text).toMatch(/^Exhibit F Key Personnel\n\| Name \| Role \|/);
    expect(after.parent_requirement_id).toBe(heading.requirement_id);
  });

  it("takes the place of rows nobody worked on when the file is read again, and leaves rows somebody did", async () => {
    const parts: Part[] = ["Table 1-5: KPI Comparison", [HEADER, BLANK, BLANK]];
    const asks = reads({ P1: { kind: "question" } });
    for (const touched of [false, true]) {
      const { db, rfp_id } = await setup(parts);
      await decomposeRequirements(db, reads({}), rfp_id, "c");
      const [title] = rowsOf(db, rfp_id);
      const { person_id } = db.insert(people).values({ name: "Lee Writer" }).returning().get();
      if (touched) editRequirement(db, { rfp_id, requirement_id: title.requirement_id, actor_id: person_id, text: "Table 1-5: our KPIs", mandatory_level: title.mandatory_level, kind: title.kind });
      await rereadRequirements(db, asks, rfp_id, "c2", person_id);
      const texts = rowsOf(db, rfp_id).map((r) => r.requirement_text);
      if (touched) expect(texts).toContain("Table 1-5: our KPIs");
      else expect(texts).toEqual([`Table 1-5: KPI Comparison\n${WHOLE}`]);
      const before = rowsOf(db, rfp_id).length;
      await decomposeRequirements(db, asks, rfp_id, "c3");
      expect(rowsOf(db, rfp_id)).toHaveLength(before);
    }
  });
});

describe("places to fill (D-651)", () => {
  const t = (rows: string[][], header_rows = 1, merges: { row: number; col: number; across: number; down: number }[] = []) => hasPlacesToFill({ rows, header_rows, merges });

  it("are blank rows under a header, a blank column, or labels with nothing beside them", () => {
    expect(t([["Name", "Role"], ["Example", "Manager"], ["", ""]])).toBe(true);
    expect(t([["Fee", "Year 1"], ["Setup", ""], ["Monthly", ""]])).toBe(true);
    expect(t([["Company", ""], ["Address", ""]], 0)).toBe(true);
  });

  it("are not odd blanks in a filled table, a space between rows, or a place a merged cell covers", () => {
    expect(t([["Day", "Hours", "Note"], ["Monday", "8 to 5", ""], ["Sunday", "Closed", "Holiday"]])).toBe(false);
    expect(t([["Day", "Hours"], ["Monday", "8 to 5"], ["", ""], ["Sunday", "Closed"]])).toBe(false);
    expect(t([["Day", "Hours"], ["Monday", ""], ["Sunday", ""]], 1, [{ row: 1, col: 0, across: 2, down: 1 }, { row: 2, col: 0, across: 2, down: 1 }])).toBe(false);
  });
});

describe("the number that names a table", () => {
  it.each([
    ["Table 1-5: KPI Comparison", "Table 1-5"],
    ["Form A Client References", "Form A"],
    ["Form of Proposal", null],
  ])("is read from its title: %s", (title, number) => expect(tableNumber(title)).toBe(number));

  it.each([
    ["Form A", "Complete Form A for each client.", true],
    ["Form A", "TSI must perform a review of each platform a client uses.", false],
    ["Table 1", "See Table 1.", true],
    ["Table 1", "See Table 1-5.", false],
    ["Table 1", "See Table 1\u20135.", false],
    ["Table 1", "See Table 1.2 and Table 10.", false],
    ["Table 1-5", "Use Table 1\u20135 as a template.", true],
  ])("%s, in: %s", (number, words, named) => expect(namesTable(number).test(words)).toBe(named));
});
