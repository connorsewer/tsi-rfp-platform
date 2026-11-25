import ExcelJS from "exceljs";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import { people, practice_rfps, requirements, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { decideGate } from "./gates";
import { requirementsView } from "./requirements-view";
import { markGate } from "./gate-mark";
import { buildGatesExport, cellSafe, EXPORT_FAILED, exportError, RFP_NOT_FOUND, seesRfp, cleanChoice, exportGates, expertGroup, groupCounts, parseChoice, pickGates, recordGatesExport, sameWords } from "./gates-export";

const SARAH = "sarah.sanchez";
const TERM = "For a period of at least three years following the date particular services are provided, Company shall keep records.";

function setup() {
  const db = openDb(":memory:");
  const rfp = db.insert(rfp_opportunities).values({ rfp_name: "Collection services", issuer_name: "Oakland City Council", solicitation_number: "27-007-LS", lifecycle_state: "package_ready" }).returning().get();
  let ordinal = 0;
  const row = (text: string, category: string, kind: "question" | "instruction" | "heading" = "instruction", label: string | null = `${ordinal + 1}`) =>
    db
      .insert(requirements)
      .values({ rfp_id: rfp.rfp_id, ordinal: ordinal++, source_label: label, category, kind, heading_level: kind === "heading" ? 1 : null, mandatory_level: "requested", requirement_text: text, normalized_requirement: text })
      .returning()
      .get();
  const gate = (r: { requirement_id: string }) => markGate(db, { rfp_id: rfp.rfp_id, requirement_id: r.requirement_id, actor_id: SARAH }).gate_id!;
  row("Records and audit", "other", "heading", null);
  const audit = row(TERM, "finance");
  const insurance = row("=HYPERLINK(\"x\") Company shall carry general liability insurance of $2,000,000.", "insurance");
  const staff = row("Company shall keep a named account manager.", "staffing");
  row("Audit", "other", "heading", null);
  const twin = row(`  ${TERM.toUpperCase()} `, "finance", "instruction", null);
  const decided = row("Company shall hold a California collection agency license.", "legal");
  const ids = { audit: gate(audit), insurance: gate(insurance), staff: gate(staff), twin: gate(twin), decided: gate(decided) };
  decideGate(db, { gate_id: ids.decided, final_disposition: "pass", decided_by: SARAH, notes: "Licensed." });
  return { db, rfp_id: rfp.rfp_id, rows: { audit, twin, decided } };
}

describe("expertGroup (D-395)", () => {
  it("suggests a group from free-text categories", () => {
    expect(expertGroup("pricing_and_payment")).toBe("finance");
    expect(expertGroup("contractual term, renewal, and termination")).toBe("compliance");
    expect(expertGroup("insurance_cgl_and_umbrella")).toBe("other");
    expect(expertGroup("staffing")).toBe("hr");
    expect(expertGroup("data security")).toBe("it");
    expect(expertGroup("licensing")).toBe("compliance");
    expect(expertGroup("other")).toBe("other");
    expect(expertGroup(null)).toBe("other");
  });
});

describe("sameWords (D-395)", () => {
  it("pairs words that match exactly, setting aside case, spaces and marks", () => {
    expect(sameWords(TERM, `  ${TERM.toUpperCase()}`)).toBe(true);
    expect(sameWords("Company shall keep “records”.", "company shall keep records")).toBe(true);
  });
  it("never pairs a near match, or two rows that differ in a number", () => {
    expect(sameWords(TERM, TERM.replace("three", "five"))).toBe(false);
    expect(sameWords("Keep records for 3 years.", "Keep records for 5 years.")).toBe(false);
    expect(sameWords("", "")).toBe(false);
  });
});

describe("exportGates and pickGates (D-395)", () => {
  it("names each gate's section by its full heading path (D-578)", () => {
    const db = openDb(":memory:");
    const rfp = db.insert(rfp_opportunities).values({ rfp_name: "Paths", issuer_name: "Paths" }).returning().get();
    const add = (ordinal: number, text: string, kind: "heading" | "instruction", label: string, level: number | null) =>
      db.insert(requirements).values({ rfp_id: rfp.rfp_id, ordinal, source_label: label, category: "security", kind, heading_level: level, mandatory_level: "mandatory", requirement_text: text, normalized_requirement: text }).returning().get();
    add(0, "Confidentiality of Records", "heading", "14", 1);
    add(1, "Notice of Impermissible Use", "heading", "14.1", 2);
    const r = add(2, "Contractor will give notice within one business day.", "instruction", "14.1.1", null);
    markGate(db, { rfp_id: rfp.rfp_id, requirement_id: r.requirement_id, actor_id: SARAH });
    expect(exportGates(db, rfp.rfp_id)[0].section).toBe("14 Confidentiality of Records › 14.1 Notice of Impermissible Use");
  });

  it("lists the Gates view's gates with section, reference, group and twins", () => {
    const { db, rfp_id } = setup();
    const gates = exportGates(db, rfp_id);
    expect(gates).toHaveLength(5);
    const [audit, , , twin, decided] = gates;
    expect(audit).toMatchObject({ reference: "2", label: "Row 2", group: "finance", open: true, section: "Records and audit" });
    // The twin has no reference of its own, so it is named by Signet's row.
    expect(twin).toMatchObject({ reference: null, group: "finance", section: "Audit" });
    expect(audit.same).toEqual([twin.label]);
    expect(twin.same).toEqual(["2"]);
    expect(decided).toMatchObject({ open: false, group: "compliance" });
  });

  it("sends a buyer's table in a gate as its rows' words, never as stored table lines (D-407)", async () => {
    const { db, rfp_id } = setup();
    const t = "What percent will the Contractor charge?\n| New Accounts: |  |\n| Other: |  |";
    const r = db.insert(requirements).values({ rfp_id, ordinal: 99, source_label: "17", category: "pricing", kind: "question", mandatory_level: "requested", requirement_text: t, normalized_requirement: t }).returning().get();
    markGate(db, { rfp_id, requirement_id: r.requirement_id, actor_id: SARAH });
    const gate = exportGates(db, rfp_id).find((g) => g.reference === "17")!;
    expect(gate.text).toBe("What percent will the Contractor charge?\nNew Accounts:\nOther:");
    const text = await buildGatesExport(db, rfp_id, { group: null, open: true, file: null }, "text", "Sarah Sanchez Anderson", SARAH);
    expect(text.text).toContain("New Accounts:");
    expect(text.text).not.toContain("|");
  });

  it("picks open gates by default, and counts each group for the dialog", () => {
    const { db, rfp_id } = setup();
    const gates = exportGates(db, rfp_id);
    expect(pickGates(gates, { group: null, open: true, file: null })).toHaveLength(4);
    expect(pickGates(gates, { group: null, open: false, file: null })).toHaveLength(5);
    expect(pickGates(gates, { group: "finance", open: true, file: null })).toHaveLength(2);
    expect(groupCounts(gates, { open: true, file: null })).toEqual({ all: 4, finance: 2, compliance: 0, hr: 1, it: 0, other: 1 });
  });
});

describe("Assigned to (Nikki, 11-08)", () => {
  it("names the person assigned to each gate in Excel, Word and text, empty when nobody is, never the suggested expert", async () => {
    const { db, rfp_id, rows } = setup();
    const kelsey = db.insert(people).values({ name: "Kelsey Moore" }).returning().get();
    db.update(requirements).set({ expert_person_id: kelsey.person_id, expert_set_by: SARAH, expert_set_at: new Date().toISOString() }).where(eq(requirements.requirement_id, rows.audit.requirement_id)).run();
    const choice = { group: null, open: true, file: null };

    const built = await buildGatesExport(db, rfp_id, choice, "xlsx", "Sarah Sanchez Anderson", SARAH);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(built.buffer! as unknown as ArrayBuffer);
    const ws = wb.getWorksheet("Gates")!;
    const col = (ws.getRow(1).values as unknown[]).indexOf("Assigned to");
    expect(col).toBeGreaterThan(0);
    const byRow = new Map<string, string>();
    ws.eachRow((r, n) => n > 1 && byRow.set(String(r.getCell((ws.getRow(1).values as unknown[]).indexOf("Signet row")).value), String(r.getCell(col).value ?? "")));
    expect(byRow.get("Row 2")).toBe("Kelsey Moore");
    expect([...byRow.entries()].filter(([k]) => k !== "Row 2").every(([, v]) => v === "")).toBe(true);

    const text = (await buildGatesExport(db, rfp_id, choice, "text", "Sarah Sanchez Anderson", SARAH)).text!;
    expect(text.match(/Assigned to: /g)).toHaveLength(1);
    expect(text).toContain(`${TERM}\nAssigned to: Kelsey Moore`);

    const word = await buildGatesExport(db, rfp_id, choice, "docx", "Sarah Sanchez Anderson", SARAH);
    const { default: JSZip } = await import("jszip");
    const xml = await (await JSZip.loadAsync(word.buffer!)).file("word/document.xml")!.async("string");
    expect(xml).toContain("Assigned to: Kelsey Moore");

    // Signet's suggested expert is only a suggestion: a row with a suggestion and no owner goes out with nobody named.
    const view = requirementsView(db, rfp_id).rows.map((r) => (r.gate && r.expert?.suggested !== false ? { ...r, expert: { kind: "person" as const, id: "x", name: "Suggested Person", area: "Finance", suggested: true } } : r));
    const gates = exportGates(db, rfp_id, view);
    expect(gates.filter((g) => g.assigned)).toEqual([expect.objectContaining({ assigned: "Kelsey Moore" })]);
    expect(JSON.stringify(gates)).not.toContain("Suggested Person");
  });
});

describe("buildGatesExport (D-395)", () => {
  it("writes Excel with empty columns for the expert, a guard on formulas, and nothing internal", async () => {
    const { db, rfp_id } = setup();
    const built = await buildGatesExport(db, rfp_id, { group: null, open: true, file: null }, "xlsx", "Sarah Sanchez Anderson", SARAH);
    expect(built).toMatchObject({ name: "OCC RFP 27-007-LS gates.xlsx", count: 4 });
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(built.buffer! as unknown as ArrayBuffer);
    const ws = wb.getWorksheet("Gates")!;
    expect(ws.getRow(1).values).toContain("Can TSI meet this? (We meet this / We cannot meet this as written)");
    expect(ws.rowCount).toBe(5);
    const cells = ws.getSheetValues().flat().map(String).join("\n");
    expect(cells).toContain("'=HYPERLINK");
    expect(cells).not.toContain("Licensed.");
    expect(wb.getWorksheet("About this file")).toBeDefined();
  });

  it("writes Word and text for one group", async () => {
    const { db, rfp_id } = setup();
    const choice = { group: "finance" as const, open: true, file: null };
    const word = await buildGatesExport(db, rfp_id, choice, "docx", "Sarah Sanchez Anderson", SARAH);
    expect(word).toMatchObject({ name: "OCC RFP 27-007-LS gates, Finance.docx", count: 2 });
    expect(word.buffer!.subarray(0, 2).toString()).toBe("PK");
    const text = await buildGatesExport(db, rfp_id, choice, "text", "Sarah Sanchez Anderson", SARAH);
    expect(text.text).toMatch(/^OCC RFP 27-007-LS · Finance gates \(2\)\nFor each gate, please say We meet this or We cannot meet this as written/);
    expect(text.text).toContain("Same words as");
  });

  it("refuses an RFP that is not there, and another person's practice RFP, in the same words", async () => {
    const { db, rfp_id } = setup();
    const choice = { group: null, open: true, file: null };
    await expect(buildGatesExport(db, "nope", choice, "text", "x", SARAH)).rejects.toThrow(RFP_NOT_FOUND);
    db.insert(practice_rfps).values({ rfp_id, actor_id: "neil.brooks" }).run();
    await expect(buildGatesExport(db, rfp_id, choice, "text", "Sarah Sanchez Anderson", SARAH)).rejects.toThrow(RFP_NOT_FOUND);
    expect(seesRfp(db, rfp_id, SARAH)).toBe(false);
    // Its own person sees it.
    expect((await buildGatesExport(db, rfp_id, choice, "text", "Neil Brooks", "neil.brooks")).count).toBe(4);
    expect(seesRfp(db, rfp_id, "neil.brooks")).toBe(true);
  });

  it("shows a fixed sentence for any failure but not found", () => {
    expect(exportError(new Error(RFP_NOT_FOUND))).toBe(RFP_NOT_FOUND);
    expect(exportError(new Error("SQLITE_BUSY: database is locked"))).toBe(EXPORT_FAILED);
  });
});

describe("recordGatesExport (D-395)", () => {
  it("records who, which gates, the group and the format, once for the same file within a minute", () => {
    const { db, rfp_id } = setup();
    const choice = { group: "finance" as const, open: true, file: null };
    const ids = pickGates(exportGates(db, rfp_id), choice).map((g) => g.id);
    recordGatesExport(db, rfp_id, SARAH, choice, "xlsx", ids);
    recordGatesExport(db, rfp_id, SARAH, choice, "xlsx", ids);
    recordGatesExport(db, rfp_id, SARAH, choice, "docx", ids);
    const events = db.select().from(workflow_events).where(eq(workflow_events.event_type, "export.gates_exported")).all();
    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject({ actor_id: SARAH, reason: "Downloaded 2 open Finance gates as Excel" });
    expect(events[0].metadata).toMatchObject({ group: "finance", open_only: true, format: "xlsx", gates: 2, gate_ids: ids });
  });
});

describe("parseChoice and cleanChoice (D-395)", () => {
  it("takes a known group and a plain file id, and refuses anything else", () => {
    expect(parseChoice(new URLSearchParams("group=hr&gates=every"))).toEqual({ group: "hr", open: false, file: null });
    expect(parseChoice(new URLSearchParams("group=sales"))).toBeNull();
    expect(parseChoice(new URLSearchParams("file=../x"))).toBeNull();
    expect(cleanChoice({ group: "it", open: true, file: "pkg_1" })).toEqual({ group: "it", open: true, file: "pkg_1" });
    expect(cleanChoice("x")).toBeNull();
  });
  it("guards a cell that would run as a formula", () => {
    expect(cellSafe("+1")).toBe("'+1");
    expect(cellSafe("Plain")).toBe("Plain");
  });
});
