import fs from "node:fs";
import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { addRequirement, editRequirement, removeRequirement } from "@/lib/extract/edit";
import { putBackRow, REQUIREMENT_REVERSERS } from "@/lib/extract/requirement-undo";
import { linedRows } from "@/lib/extract/lined";
import type { WorkflowEventRow } from "@/lib/domain/events";
import type { Principal } from "@/lib/actions/principal";
import { FIELD_KEYS, proposalBody } from "./build";
import { fillProposal, type BodyItem, type ProposalFields } from "./fill";
import { templatePath, TEMPLATE_IDS } from "./templates";

/**
 * D-594. A line break a person types in a question's words prints in the branded proposal: one paragraph per line, the
 * number in front of the first, the answer box under the last, as a joined row prints (D-452). A row the reader kept on
 * several lines still prints as before when a person fixes a word and leaves its lines.
 */

const RFP = "7e1f0c2a-0000-4000-8000-000000000001";
const id = (n: number) => `7e1f0c2a-0000-4000-8000-${String(1000 + n).padStart(12, "0")}`;
const WRITER = "dana.reyes";
const dana: Principal = { person_id: WRITER, actor_id: WRITER, role: "writer", via: "button", correlation_id: "c-page" };
const MULTI = "Describe your dispute process.\nInclude timelines for each step.";

/** An invented RFP: a heading, a one-line question, and a question the reader kept on two lines. */
function seeded(): Db {
  const db = openDb(":memory:");
  db.insert(S.people).values({ person_id: WRITER, name: "Dana Reyes" }).run();
  db.insert(S.rfp_opportunities).values({ rfp_id: RFP, rfp_name: "Invented Collections", issuer_name: "Invented Agency", lifecycle_state: "drafting" }).run();
  const row = (n: number, text: string, kind: "question" | "heading", label: string | null, heading_level: number | null = null) =>
    db.insert(S.requirements).values({ requirement_id: id(n), rfp_id: RFP, ordinal: n, requirement_text: text, normalized_requirement: text, category: "general", kind, heading_level, mandatory_level: "mandatory", source_label: label }).run();
  row(1, "Contract Terms", "heading", "4.2", 2);
  row(2, "Ending the Contract Early Describe the fees to end the contract early.", "question", "4.2.1");
  row(3, MULTI, "question", "4.2.3");
  return db;
}

const row = (db: Db, n: number) => db.select().from(S.requirements).all().find((r) => r.requirement_id === id(n))!;
const edit = (db: Db, n: number, text: string) =>
  editRequirement(db, { rfp_id: RFP, requirement_id: id(n), text, label: row(db, n).source_label, mandatory_level: "mandatory", kind: "question", actor_id: WRITER });
const fields = Object.fromEntries(FIELD_KEYS.map((k) => [k, ""])) as unknown as ProposalFields;

async function documentXml(body: BodyItem[]): Promise<string> {
  const template = TEMPLATE_IDS[0];
  const out = await fillProposal(fs.readFileSync(templatePath(template)), { template, cover: "editorial", lockup: "tsi", fields, body, appendices: [] });
  return (await JSZip.loadAsync(out.buffer)).file("word/document.xml")!.async("string");
}

/** The response as Word shows it, from the heading to the last answer box: each paragraph's style and words, and each answer box. */
async function lines(db: Db): Promise<string[]> {
  const xml = await documentXml(proposalBody(db, RFP, "latest"));
  const part = xml.slice(xml.lastIndexOf("<w:p>", xml.indexOf("Contract Terms")), xml.lastIndexOf("</w:sdt>") + "</w:sdt>".length);
  return [...part.matchAll(/<w:sdt>[\s\S]*?<\/w:sdt>|<w:p[ >][\s\S]*?<\/w:p>/g)].map(([b]) => {
    if (b.startsWith("<w:sdt>")) return `[answer ${/w:alias w:val="([^"]+)"/.exec(b)![1]}]`;
    const style = /<w:pStyle w:val="([^"]+)"/.exec(b)?.[1] ?? "-";
    return `${style}: ${[...b.matchAll(/<w:t[^>]*>([^<]*)<\/w:t>/g)].map((m) => m[1]).join("")}`;
  });
}

describe("line breaks a person typed in the branded proposal (D-594)", () => {
  it("prints a question a person broke into lines one paragraph per line, the number on the first, as a browser sends the break", async () => {
    const db = seeded();
    const before = await lines(db);
    expect(before.slice(1, 3)).toEqual(["TSIQuestionwithoutNumber: 4.2.1  Ending the Contract Early Describe the fees to end the contract early.", "[answer Answer 4.2.1]"]);
    // A browser's text box sends a typed line break as "\r\n".
    expect(edit(db, 2, "Ending the Contract Early \r\nDescribe the fees to end the contract early.")).toMatchObject({ ok: true });
    expect((await lines(db)).slice(1, 4)).toEqual([
      "TSIQuestionwithoutNumber: 4.2.1  Ending the Contract Early",
      "TSIQuestionwithoutNumber: Describe the fees to end the contract early.",
      "[answer Answer 4.2.1]",
    ]);
  });

  it("keeps the lines after a later edit that leaves them, and prints as before once the edits are undone", async () => {
    const db = seeded();
    const before = await lines(db);
    expect(edit(db, 2, "Ending the Contract Early\nDescribe the fees to end the contract early.")).toMatchObject({ ok: true });
    expect(edit(db, 2, "Ending the Contract Early\nDescribe each fee to end the contract early.")).toMatchObject({ ok: true });
    expect((await lines(db)).slice(1, 3)).toEqual(["TSIQuestionwithoutNumber: 4.2.1  Ending the Contract Early", "TSIQuestionwithoutNumber: Describe each fee to end the contract early."]);
    const events = (db.select().from(S.workflow_events).all() as WorkflowEventRow[]).filter((e) => e.event_type === "requirement.edited");
    for (const e of events.reverse()) expect(REQUIREMENT_REVERSERS["requirement.edited"](db, e, { principal: dana, undoes_turn: "t-1", reason: "Undone." }).ok).toBe(true);
    expect(await lines(db)).toEqual(before);
  });

  it("prints a row the reader kept on several lines as before when a person fixes a word and leaves its lines", async () => {
    const db = seeded();
    const before = await lines(db);
    expect(edit(db, 3, MULTI.replace("timelines", "the timelines"))).toMatchObject({ ok: true });
    expect(proposalBody(db, RFP, "latest").some((b) => "joined" in b)).toBe(false);
    expect(await lines(db)).toEqual(before.map((l) => l.replace("timelines", "the timelines")));
  });

  it("prints a question a person added with a line break line by line", async () => {
    const db = seeded();
    expect(addRequirement(db, { rfp_id: RFP, text: "Credits Owed\nDescribe how credits are paid.", label: "4.2.2", mandatory_level: "mandatory", kind: "question", actor_id: WRITER, after: id(2) })).toMatchObject({ ok: true });
    const out = await lines(db);
    const at = out.findIndex((l) => l.includes("Credits Owed"));
    expect(out.slice(at, at + 3)).toEqual(["TSIQuestionwithoutNumber: 4.2.2  Credits Owed", "TSIQuestionwithoutNumber: Describe how credits are paid.", "[answer Answer 4.2.2]"]);
  });

  it("prints a row the reader kept on several lines as before when a person removes it and puts it back", async () => {
    const db = seeded();
    const before = await lines(db);
    expect(removeRequirement(db, { rfp_id: RFP, requirement_id: id(3), actor_id: WRITER })).toMatchObject({ ok: true });
    expect(putBackRow(db, dana, { rfp_id: RFP, requirement_id: id(3) })).toMatchObject({ ok: true });
    expect(linedRows(db, RFP).has(id(3))).toBe(false);
    expect(await lines(db)).toEqual(before);
  });
});
