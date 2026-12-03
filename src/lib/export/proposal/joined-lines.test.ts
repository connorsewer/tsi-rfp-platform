import fs from "node:fs";
import path from "node:path";
import JSZip from "jszip";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { addRequirement, editRequirement, joinRows, joinWithNext, splitRow } from "@/lib/extract/edit";
import { REQUIREMENT_REVERSERS, unjoinRows } from "@/lib/extract/requirement-undo";
import type { WorkflowEventRow } from "@/lib/domain/events";
import type { Principal } from "@/lib/actions/principal";
import { FIELD_KEYS, proposalBody } from "./build";
import { fillProposal, type BodyItem, type ProposalFields } from "./fill";
import { templatePath, TEMPLATE_IDS } from "./templates";

/**
 * D-452 (Nikki, NJNG 2026-11-09). Rows a person joined print as the RFP laid them out: each joined line its own
 * paragraph, a bulleted line as one Word bullet, and one answer box under the last line. Nothing else changes:
 * a question nobody joined prints byte for byte as it did before, even when its words hold line breaks (a table,
 * a passage the reader kept on several lines).
 */

const RFP = "0b6b2f43-0000-4000-8000-000000000001";
const FILE = "0b6b2f43-0000-4000-8000-000000000002";
const id = (n: number) => `0b6b2f43-0000-4000-8000-${String(1000 + n).padStart(12, "0")}`;
const EXEC = [
  "Provide a brief history of your company, including founding year/years in business, company size, annual revenue, and core business areas. Please identify your parent company and names of subsidiaries, if any.",
  "Provide an overview of your Accounts Receivable Collection Services, including core functionality, automation capabilities, collector workspaces, communication tools, payment management, dispute handling, reporting, and administrative controls.",
  "Provide contact information – primary and secondary – including name, title, direct phone number and email address",
];
const TABLE = "Complete the volume table.\n| Year | Accounts |\n| --- | --- |\n| 2025 | 10,000 |\n| 2026 | 12,000 |";
const MULTI = "Describe your dispute process.\nInclude timelines for each step.";
const nikki: Principal = { person_id: "p-nikki", actor_id: "nikki.parker", role: "writer", via: "button", correlation_id: "c-page" };

/** NJNG's Exhibit A as the PDF prints it, and below it questions nobody joins: a table, a multi-line passage, a plain bullet. */
function njng(): Db {
  const db = openDb(":memory:");
  db.insert(S.rfp_opportunities).values({ rfp_id: RFP, rfp_name: "NJR AR Collection Solution", issuer_name: "NJNG", lifecycle_state: "drafting" }).run();
  db.insert(S.package_items).values({ package_item_id: FILE, rfp_id: RFP, source_type: "manual_upload", original_filename: "njng.pdf", normalized_display_name: "njng.pdf", captured_by: "t", storage_reference: "x", document_type: "solicitation" }).run();
  const passage = (passage_id: string, ordinal: number, text: string, body_start: number, style: object) =>
    db.insert(S.document_passages).values({ passage_id, package_item_id: FILE, rfp_id: RFP, ordinal, shape: "paragraph", text, label: null, body_start, page: 7, locator: "page 7", anchor: [], style, char_count: text.length }).run();
  const row = (n: number, text: string, kind: "question" | "heading", passage_ids: string[], heading_level: number | null = null) =>
    db.insert(S.requirements).values({ requirement_id: id(n), rfp_id: RFP, ordinal: n, requirement_text: text, normalized_requirement: text, category: "general", kind, heading_level, mandatory_level: "mandatory", source_label: null, source_reference_ids: [`ref-${n}`], passage_ids }).run();
  passage("pa", 0, "Exhibit A: Executive Summary", 0, {});
  EXEC.forEach((t, i) => passage(`p${i}`, i + 1, `• ${t}`, 2, { bullet: true }));
  passage("pb", 10, "Exhibit B: Operations", 0, {});
  passage("pt", 11, TABLE, 0, {});
  passage("pm", 12, MULTI, 0, {});
  passage("pu", 13, "• Describe your reporting.", 2, { bullet: true });
  row(109, "Exhibit A: Executive Summary", "heading", ["pa"], 2);
  EXEC.forEach((t, i) => row(110 + i, t, "question", [`p${i}`]));
  row(119, "Exhibit B: Operations", "heading", ["pb"], 2);
  row(120, TABLE, "question", ["pt"]);
  row(121, MULTI, "question", ["pm"]);
  row(122, "Describe your reporting.", "question", ["pu"]);
  return db;
}

const join = (db: Db, ns: number[]) => joinRows(db, { rfp_id: RFP, requirement_ids: ns.map(id), actor_id: "nikki.parker" });
const fields = Object.fromEntries(FIELD_KEYS.map((k) => [k, ""])) as unknown as ProposalFields;

async function documentXml(body: BodyItem[]): Promise<string> {
  const template = TEMPLATE_IDS[0];
  const out = await fillProposal(fs.readFileSync(templatePath(template)), { template, cover: "editorial", lockup: "tsi", fields, body, appendices: [] });
  return (await JSZip.loadAsync(out.buffer)).file("word/document.xml")!.async("string");
}

/** From the first heading to the last answer box: the part of the file the questions print in. */
function response(xml: string): string {
  return xml.slice(xml.lastIndexOf("<w:p>", xml.indexOf("Exhibit A: Executive Summary")), xml.lastIndexOf("</w:sdt>") + "</w:sdt>".length);
}

/** The response as Word shows it: each paragraph's style and words, and each answer box. */
function lines(xml: string, part = response(xml)): string[] {
  return [...part.matchAll(/<w:sdt>[\s\S]*?<\/w:sdt>|<w:p[ >][\s\S]*?<\/w:p>/g)].map(([b]) => {
    if (b.startsWith("<w:sdt>")) return `[answer ${/w:alias w:val="([^"]+)"/.exec(b)![1]}]`;
    const style = /<w:pStyle w:val="([^"]+)"/.exec(b)?.[1] ?? "-";
    return `${style}: ${[...b.matchAll(/<w:t[^>]*>([^<]*)<\/w:t>/g)].map((m) => m[1]).join("")}`;
  });
}

describe("joined rows in the branded proposal (D-452)", () => {
  it("prints NJNG's joined Executive Summary as the heading, three bullets with no typed mark, then one answer box", async () => {
    const db = njng();
    expect(join(db, [110, 111, 112])).toMatchObject({ ok: true });
    const out = lines(await documentXml(proposalBody(db, RFP, "latest"))).slice(0, 5);
    expect(out).toEqual([
      "Heading2: Exhibit A: Executive Summary",
      `TSIQuestionBullet: ${EXEC[0]}`,
      `TSIQuestionBullet: ${EXEC[1]}`,
      `TSIQuestionBullet: ${EXEC[2]}`,
      "[answer Answer #111]",
    ]);
    // The last bullet stays on the page with its answer box; the lines above it may break across pages.
    const xml = response(await documentXml(proposalBody(db, RFP, "latest")));
    const paras = [...xml.matchAll(/<w:p[ >][\s\S]*?<\/w:p>/g)].map(([p]) => p).filter((p) => p.includes("TSIQuestionBullet"));
    expect(paras.slice(0, 3).map((p) => p.includes("<w:keepNext/>"))).toEqual([false, false, true]);
  });

  it("prints a question nobody joined byte for byte as before, even with a table or a multi-line passage in its words", async () => {
    const db = njng();
    const body = proposalBody(db, RFP, "latest");
    // The words that would split, if the rule were "\n" and not a person's join.
    expect(body.filter((b) => b.kind === "question" && b.text.includes("\n")).length).toBe(2);
    expect(body.some((b) => "joined" in b)).toBe(false);
    // Taken on main before D-452 (cd9c2f99). If a later change to the template or fill moves it on purpose, write it again from that change's main.
    const golden = fs.readFileSync(path.join(__dirname, "__fixtures__", "unjoined-response.xml"), "utf8");
    expect(response(await documentXml(body))).toBe(golden);
  });

  it("prints as before once the join is undone, or the joined row is split again", async () => {
    const db = njng();
    const before = response(await documentXml(proposalBody(db, RFP, "latest")));
    const undone = join(db, [110, 111, 112]);
    expect(unjoinRows(db, nikki, { rfp_id: RFP, batch: undone.batch! })).toMatchObject({ ok: true });
    expect(response(await documentXml(proposalBody(db, RFP, "latest")))).toBe(before);

    expect(join(db, [110, 111])).toMatchObject({ ok: true });
    const text = db.select().from(S.requirements).all().find((r) => r.requirement_id === id(110))!.requirement_text;
    expect(splitRow(db, { rfp_id: RFP, requirement_id: id(110), at: text.indexOf("\n") + 1, first_kind: "question", second_kind: "question", actor_id: "nikki.parker" })).toMatchObject({ ok: true });
    expect(proposalBody(db, RFP, "latest").some((b) => "joined" in b)).toBe(false);
  });

  it("prints a pair joined with Join with next line by line too, and as before once that join is taken back", async () => {
    const db = njng();
    const before = response(await documentXml(proposalBody(db, RFP, "latest")));
    expect(joinWithNext(db, { rfp_id: RFP, requirement_id: id(110), next_id: id(111), actor_id: "nikki.parker" })).toMatchObject({ ok: true });
    const out = lines(await documentXml(proposalBody(db, RFP, "latest"))).slice(0, 5);
    expect(out).toEqual(["Heading2: Exhibit A: Executive Summary", `TSIQuestionBullet: ${EXEC[0]}`, `TSIQuestionBullet: ${EXEC[1]}`, "[answer Answer #111]", `TSIQuestionBullet: ${EXEC[2]}`]);
    // Taken back the way Undo this turn does; withoutReversed then cancels the join.
    const events = db.select().from(S.workflow_events).all() as WorkflowEventRow[];
    for (const e of events.reverse()) {
      const done = REQUIREMENT_REVERSERS[e.event_type as "requirement.edited" | "requirement.removed"](db, e, { principal: nikki, undoes_turn: "t-1", reason: "Undone." });
      expect(done.ok).toBe(true);
    }
    expect(response(await documentXml(proposalBody(db, RFP, "latest")))).toBe(before);
  });

  it("prints a table joined into a question one paragraph per table line, and a join with no line break as before", async () => {
    const db = njng();
    const before = lines(await documentXml(proposalBody(db, RFP, "latest")));
    expect(joinWithNext(db, { rfp_id: RFP, requirement_id: id(120), next_id: id(121), actor_id: "nikki.parker" })).toMatchObject({ ok: true });
    const after = lines(await documentXml(proposalBody(db, RFP, "latest")));
    const at = after.indexOf("Heading2: Exhibit B: Operations");
    expect(after.slice(at + 1, at + 7)).toEqual([
      "TSIQuestionwithoutNumber: Complete the volume table.",
      "TSIQuestionwithoutNumber: Year Accounts",
      "TSIQuestionwithoutNumber: 2025 10,000",
      "TSIQuestionwithoutNumber: 2026 12,000",
      "TSIQuestionwithoutNumber: Describe your dispute process.",
      "TSIQuestionwithoutNumber: Include timelines for each step.",
    ]);
    expect(before).not.toEqual(after);

    // A sentence the read cut in two, joined with a space: no line break, so not a byte changes (Oregon's five joins).
    const one = openDb(":memory:");
    one.insert(S.rfp_opportunities).values({ rfp_id: RFP, rfp_name: "Oregon", issuer_name: "Oregon", lifecycle_state: "drafting" }).run();
    const row = (n: number, text: string, kind: "question" | "heading", heading_level: number | null = null) =>
      one.insert(S.requirements).values({ requirement_id: id(n), rfp_id: RFP, ordinal: n, requirement_text: text, normalized_requirement: text, category: "general", kind, heading_level, mandatory_level: "mandatory" }).run();
    row(1, "Exhibit A: Executive Summary", "heading", 2);
    row(2, "Describe how you will", "question");
    row(3, "staff the program.", "question");
    const joinedText = "Describe how you will staff the program.";
    expect(joinWithNext(one, { rfp_id: RFP, requirement_id: id(2), next_id: id(3), actor_id: "nikki.parker" })).toMatchObject({ ok: true });
    const body = proposalBody(one, RFP, "latest");
    expect(body[1]).toMatchObject({ text: joinedText, joined: true });
    const plain = body.map((b) => ("joined" in b ? (({ joined: _j, ...rest }) => rest)(b as Extract<BodyItem, { kind: "question" }>) : b)) as BodyItem[];
    expect(response(await documentXml(body))).toBe(response(await documentXml(plain)));
  });

  it("keeps a person's join after they edit the joined words, and prints a joined question sent to the buyer's form line by line", async () => {
    const db = njng();
    join(db, [110, 111, 112]);
    const joined = db.select().from(S.requirements).all().find((r) => r.requirement_id === id(110))!;
    expect(editRequirement(db, { rfp_id: RFP, requirement_id: id(110), text: joined.requirement_text.replace("email address", "email address."), mandatory_level: "mandatory", kind: "question", actor_id: "nikki.parker" })).toMatchObject({ ok: true });
    const body = proposalBody(db, RFP, "latest");
    const q = body.find((b) => b.kind === "question" && b.id === id(110));
    expect(q).toMatchObject({ joined: true });
    const form: BodyItem = { ...(q as Extract<BodyItem, { kind: "question" }>), kind: "form", line: "See the buyer's form." } as BodyItem;
    // No answer box here, so read on from the heading to the end of the file.
    const xml = await documentXml([body[0], form]);
    const out = lines(xml, xml.slice(xml.lastIndexOf("<w:p>", xml.indexOf("Exhibit A: Executive Summary"))));
    expect(out.slice(1, 5).map((l) => l.split(":")[0])).toEqual(["TSIQuestionBullet", "TSIQuestionBullet", "TSIQuestionBullet", "TSIBodyText"]);
  });
});

describe("line breaks a person typed in the branded proposal (D-594)", () => {
  const row = (db: Db, n: number) => db.select().from(S.requirements).all().find((r) => r.requirement_id === id(n))!;
  const edit = (db: Db, n: number, text: string) => editRequirement(db, { rfp_id: RFP, requirement_id: id(n), text, label: row(db, n).source_label, mandatory_level: "mandatory", kind: "question", actor_id: "pat.writer" });
  const words = (db: Db, n: number) => row(db, n).requirement_text;

  it("prints a question a person broke into lines one paragraph per line, the number on the first, as a browser sends the break", async () => {
    const db = njng();
    db.update(S.requirements).set({ source_label: "4.2.1" }).where(eq(S.requirements.requirement_id, id(122))).run();
    // A browser's text box sends a typed line break as "\r\n".
    expect(edit(db, 122, "Ending the Contract Early \r\nDescribe your reporting.")).toMatchObject({ ok: true });
    const out = lines(await documentXml(proposalBody(db, RFP, "latest")));
    const at = out.findIndex((l) => l.includes("Ending the Contract Early"));
    expect(out.slice(at, at + 3)).toEqual(["TSIQuestionBullet: 4.2.1  Ending the Contract Early", "TSIQuestionBullet: Describe your reporting.", "[answer Answer 4.2.1]"]);
  });

  it("keeps the lines after a later edit that leaves them, and prints as before once the edit is undone", async () => {
    const db = njng();
    const before = response(await documentXml(proposalBody(db, RFP, "latest")));
    const broke = edit(db, 122, "Reporting\nDescribe your reporting.");
    expect(edit(db, 122, "Reporting\nDescribe your monthly reporting.")).toMatchObject({ ok: true });
    expect(proposalBody(db, RFP, "latest").find((b) => b.kind === "question" && b.id === id(122))).toMatchObject({ joined: true });
    const events = (db.select().from(S.workflow_events).all() as WorkflowEventRow[]).filter((e) => e.event_type === "requirement.edited");
    for (const e of events.reverse()) expect(REQUIREMENT_REVERSERS["requirement.edited"](db, e, { principal: nikki, undoes_turn: "t-1", reason: "Undone." }).ok).toBe(true);
    expect(broke.ok).toBe(true);
    expect(response(await documentXml(proposalBody(db, RFP, "latest")))).toBe(before);
  });

  it("prints a row the reader kept on several lines as before when a person fixes a word and leaves its lines", async () => {
    const db = njng();
    const before = lines(await documentXml(proposalBody(db, RFP, "latest")));
    expect(edit(db, 121, words(db, 121).replace("timelines", "the timelines"))).toMatchObject({ ok: true });
    expect(proposalBody(db, RFP, "latest").some((b) => "joined" in b)).toBe(false);
    const after = lines(await documentXml(proposalBody(db, RFP, "latest")));
    expect(after).toEqual(before.map((l) => l.replace("timelines", "the timelines")));
  });

  it("prints a question a person added with a line break line by line", async () => {
    const db = njng();
    expect(addRequirement(db, { rfp_id: RFP, text: "Credits Owed\nDescribe how credits are paid.", label: "4.2.2", mandatory_level: "mandatory", kind: "question", actor_id: "pat.writer", after: id(122) })).toMatchObject({ ok: true });
    const out = lines(await documentXml(proposalBody(db, RFP, "latest")));
    const at = out.findIndex((l) => l.includes("Credits Owed"));
    expect(out.slice(at, at + 3)).toEqual(["TSIQuestionwithoutNumber: 4.2.2  Credits Owed", "TSIQuestionwithoutNumber: Describe how credits are paid.", "[answer Answer 4.2.2]"]);
  });
});
