import { and, eq } from "drizzle-orm";
import ExcelJS from "exceljs";
import { AlignmentType, Document, Packer, Paragraph, TextRun } from "docx";
import type { Db } from "@/lib/domain/db";
import { department_asks, departments, rfp_opportunities } from "@/lib/domain/schema";
import { cellSafe, EXPERT_GROUPS, gatesOf, pickGates, type ExpertGroup, type ExportChoice, type ExportGate, type GroupWords } from "./expert-groups";
import { departmentWords } from "@/lib/people/departments";

export { cellSafe, EXPERT_GROUPS, expertGroup, gatesOf, groupCounts, GROUP_WORDS, pickGates, sameWords, type ExpertGroup, type ExportChoice, type ExportGate, type GroupWords } from "./expert-groups";
import { requirementsView, type RequirementView } from "./requirements-view";
import { exportKey, lastEvent, recordEvent } from "@/lib/export/paths";
import { rfpShortName } from "@/lib/rfp/short-name";
import { dayInZone, teamZone } from "@/lib/time/zone";
import { dayName } from "@/lib/format/calendar";
import { hiddenRfp } from "@/lib/shell/missing";
import { rowsAsWords } from "@/lib/text/rich";

/**
 * D-395. Gates out of Signet to send to experts by email (Nikki, 11-05: Sarah sends each group's gates in the
 * format the experts already use). One row per gate: its group, row, section, file and page, the RFP's words, the
 * gates with the same words, and empty columns for the expert. Nothing internal goes out: no notes, no Signet
 * reasons, no expert links and no answers already recorded. Each export is one `export.gates_exported` event.
 */

export const EXPORT_FORMATS = ["xlsx", "docx", "text"] as const;
export type ExportFormat = (typeof EXPORT_FORMATS)[number];
const FORMAT_WORDS: Record<ExportFormat, string> = { xlsx: "Excel", docx: "Word", text: "text" };

/** Every gate the Gates view lists, in the view's order, with what the export needs. */
export function exportGates(db: Db, rfp_id: string, rows: RequirementView[] = requirementsView(db, rfp_id).rows): ExportGate[] {
  // D-407: a buyer's table in the row goes out as its rows' words, one line each, never as stored "| … |" lines.
  // D-584: the group a person chose for the gate, else Signet's suggestion (a department chosen as the row's Expert, by its key, else the category's).
  const keys = new Map(db.select({ id: departments.department_id, key: departments.key }).from(departments).all().map((d) => [d.id, d.key] as const));
  return gatesOf(rows, (id) => keys.get(id), departmentWords(db)).map((g) => ({ ...g, text: rowsAsWords(g.text) }));
}

interface Built {
  name: string;
  count: number;
  /** The gates in the file, for the record. */
  ids: string[];
  buffer?: Buffer;
  text?: string;
}

const what = (choice: ExportChoice, n: number, words: GroupWords, sentTo?: string | null) =>
  sentTo ? `${n} ${n === 1 ? "gate" : "gates"} sent to ${sentTo}` : `${n} ${choice.open ? "open " : ""}${choice.group ? `${words[choice.group]} ` : ""}${n === 1 ? "gate" : "gates"}`;

/** D-409: the gates in one send to a department, and the department's name; null when the send is not on this RFP. */
function sentGates(db: Db, rfp_id: string, send: NonNullable<ExportChoice["send"]>): { ids: Set<string>; name: string } | null {
  const rows = db
    .select({ id: department_asks.requirement_id })
    .from(department_asks)
    // Only what is still with the department: a gate moved or taken back since is not theirs to answer.
    .where(and(eq(department_asks.rfp_id, rfp_id), eq(department_asks.send_id, send.send_id), eq(department_asks.department_id, send.department_id), eq(department_asks.state, "open")))
    .all();
  const d = db.select({ name: departments.name }).from(departments).where(eq(departments.department_id, send.department_id)).get();
  return rows.length && d ? { ids: new Set(rows.map((r) => r.id)), name: d.name } : null;
}
const safeName = (s: string) => s.replace(/[\\/:*?"<>|]+/g, " ").replace(/\s+/g, " ").trim();
const ASK = "For each gate, please say We meet this or We cannot meet this as written. If you cannot meet it, say what you cannot meet. Add a note if needed.";
/** D-402: what a one-choice gate asks, above its choices. */
const PICK = "Select one. Say which one is true for TSI:";
const pickLines = (g: ExportGate) => (g.choices.length ? [PICK, ...g.choices.map((c, i) => `${i + 1}) ${c}`)] : []);
const SAME = '"Same words as" names gates with exactly the same words in another place, often the same term in two files. One answer can cover both.';
/** How a gate is named in the file: the RFP's reference when it has one, with Signet's row so it can be found again. */
const heading = (g: ExportGate) => (g.reference ? `${g.reference} (${g.label})` : g.label);
/** The gate's assigned person as a line under its words; no line when nobody is assigned. */
const assignedLine = (g: ExportGate) => (g.assigned ? [`Assigned to: ${g.assigned}`] : []);

/** What a missing RFP, or another person's practice RFP, says: the same words, so one cannot be told from the other. */
export const RFP_NOT_FOUND = "That RFP cannot be found.";
/** What any other failure says, so no internal message reaches the page. */
export const EXPORT_FAILED = "Signet could not make the file. Try again.";

/** Whether `actor_id` may see this RFP's gates: it is there, and it is not someone else's practice RFP. */
export function seesRfp(db: Db, rfp_id: string, actor_id: string): boolean {
  return !!db.select({ id: rfp_opportunities.rfp_id }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get() && !hiddenRfp(db, rfp_id, actor_id);
}

/** The words a failed build shows: the not-found sentence, or the fixed one. */
export const exportError = (err: unknown) => ((err as Error)?.message === RFP_NOT_FOUND ? RFP_NOT_FOUND : EXPORT_FAILED);

/** Builds the file (or the text) for a choice, for the person `actor_id`. Read-only: `recordGatesExport` records it. */
export async function buildGatesExport(db: Db, rfp_id: string, choice: ExportChoice, format: ExportFormat, by: string, actor_id: string): Promise<Built> {
  const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  if (!rfp || hiddenRfp(db, rfp_id, actor_id)) throw new Error(RFP_NOT_FOUND);
  const sent = choice.send ? sentGates(db, rfp_id, choice.send) : null;
  if (choice.send && !sent) throw new Error(RFP_NOT_FOUND);
  const gates = sent ? exportGates(db, rfp_id).filter((g) => sent.ids.has(g.id)) : pickGates(exportGates(db, rfp_id), choice);
  const rfpName = rfpShortName(rfp);
  const words = departmentWords(db);
  const groupName = (g: ExportGate) => sent?.name ?? g.group_words;
  const named = sent?.name ?? (choice.group ? words[choice.group] : null);
  const title = `${rfpName} · ${named ? `${named} gates` : "Gates"}`;
  const day = dayName(dayInZone(new Date(), teamZone()));
  const base = safeName(`${rfpName} gates${named ? `, ${named}` : ""}`);
  const from = `From ${by}, ${day}.`;

  if (format === "text") {
    const lines = [`${title} (${gates.length})`, ASK, ""];
    gates.forEach((g, i) => {
      const where = [`Category: ${g.category}`, g.source, g.same.length ? `Same words as ${g.same.join("; ")}` : null].filter(Boolean).join(". ");
      lines.push(`${i + 1}. ${heading(g)}${g.section ? `, ${g.section}` : ""}${where ? ` (${where})` : ""}`, g.text.trim(), ...pickLines(g), ...assignedLine(g), "");
    });
    return { name: base, count: gates.length, ids: gates.map((g) => g.id), text: lines.join("\n").trimEnd() };
  }

  if (format === "xlsx") {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("Gates", { views: [{ state: "frozen", ySplit: 1 }] });
    ws.columns = [
      { header: "Category", width: 16 },
      { header: "Department", width: 16 },
      { header: "Assigned to", width: 18 },
      { header: "RFP reference", width: 14 },
      { header: "File and page", width: 30 },
      { header: "Section", width: 22 },
      { header: "Requirement (the RFP's words)", width: 80 },
      { header: "Same words as", width: 24 },
      { header: "Can TSI meet this? (We meet this / We cannot meet this as written)", width: 26 },
      { header: "Which one is true for TSI (Select one gates)", width: 22 },
      { header: "What we cannot meet", width: 30 },
      { header: "Notes", width: 30 },
      { header: "Your name", width: 18 },
      { header: "Date", width: 12 },
      { header: "Signet row", width: 11 },
    ];
    for (const g of gates)
      ws.addRow([g.category, groupName(g), g.assigned ?? "", g.reference ?? "", g.source ?? "", g.section ?? "", [g.text, ...pickLines(g)].join("\n"), g.same.join("; "), "", "", "", "", "", "", g.label].map((v) => cellSafe(v)));
    // D-578: a filter on every column, so the person who sends the file can pick one category or group at a time.
    if (gates.length) ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: ws.columns.length } };
    ws.getRow(1).font = { bold: true };
    ws.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFE8EDFC" } };
    ws.eachRow((row) => row.eachCell((c) => (c.alignment = { wrapText: true, vertical: "top" })));
    const about = wb.addWorksheet("About this file");
    about.getColumn(1).width = 110;
    const groupLine = sent ? `These gates were sent to ${sent.name} in Signet.` : "The Department column is the department that answers each gate, as chosen in Signet. \"(suggested)\" means nobody chose one yet, so it shows the department Signet suggests. The Category column is the category of each gate's row.";
    for (const line of [title, from, `${what(choice, gates.length, words, sent?.name)}.`, ASK, SAME, groupLine, "Please send the file back to the person who sent it. That person records the answers in Signet."])
      about.addRow([cellSafe(line)]);
    return { name: `${base}.xlsx`, count: gates.length, ids: gates.map((g) => g.id), buffer: Buffer.from(await wb.xlsx.writeBuffer()) };
  }

  const children: Paragraph[] = [
    new Paragraph({ children: [new TextRun({ text: title, bold: true, size: 32 })] }),
    new Paragraph({ children: [new TextRun({ text: `${from} ${ASK}`, size: 20, color: "555555" })], spacing: { after: 240 } }),
  ];
  for (const g of gates) {
    children.push(
      new Paragraph({ children: [new TextRun({ text: `${heading(g)}${g.section ? ` · ${g.section}` : ""}`, bold: true })], spacing: { before: 240 }, border: { top: { style: "single", size: 4, color: "DDDDDD", space: 6 } } }),
      // One paragraph per line: a TextRun does not break at "\n" (a joined row's lines, a table's rows, D-407).
      ...g.text
        .trim()
        .split("\n")
        .map((line) => new Paragraph({ children: [new TextRun(line)] })),
      ...pickLines(g).map((line, i) => new Paragraph({ children: [new TextRun(i ? `☐ ${line.replace(/^\d+\) /, "")}` : line)], spacing: i ? undefined : { before: 120 } })),
    );
    for (const line of assignedLine(g)) children.push(new Paragraph({ children: [new TextRun({ text: line, size: 18, color: "666666" })] }));
    const where = [`Category: ${g.category}`, g.source, g.same.length ? `Same words as ${g.same.join("; ")}` : null].filter(Boolean).join(" · ");
    if (where) children.push(new Paragraph({ children: [new TextRun({ text: where, size: 18, color: "666666" })] }));
    children.push(
      new Paragraph({ children: [new TextRun("☐ We meet this        ☐ We cannot meet this as written")], spacing: { before: 120 } }),
      new Paragraph({ children: [new TextRun("What we cannot meet:")] }),
      new Paragraph({ children: [new TextRun("Notes:")], spacing: { after: 120 }, alignment: AlignmentType.LEFT }),
    );
  }
  const doc = new Document({ styles: { default: { document: { run: { font: "Calibri", size: 22 } } } }, sections: [{ children }] });
  return { name: `${base}.docx`, count: gates.length, ids: gates.map((g) => g.id), buffer: Buffer.from(await Packer.toBuffer(doc)) };
}

/** One event per export: who, what and when. The words name the group and format, so Activity reads it plainly. */
export function recordGatesExport(db: Db, rfp_id: string, actor_id: string, choice: ExportChoice, format: ExportFormat, ids: string[], via: "page" | "ask" = "page") {
  const count = ids.length;
  const words = departmentWords(db);
  // The same file again within a minute (a second click, a refresh) records once.
  const key = exportKey([format, choice.group ?? "all", choice.open ? "open" : "every", choice.file ?? "", choice.send?.send_id ?? "", choice.send?.department_id ?? "", actor_id, ...ids]);
  const sentTo = choice.send ? (db.select({ name: departments.name }).from(departments).where(eq(departments.department_id, choice.send.department_id)).get()?.name ?? null) : null;
  const last = lastEvent(db, rfp_id, "export.gates_exported");
  if (last?.metadata.key === key && Date.now() - Date.parse(String(last.event_at)) < 60_000) return;
  recordEvent(db, {
    rfp_id,
    event_type: "export.gates_exported",
    actor_id,
    actor_type: "user",
    correlation_id: `gates-export-${rfp_id}`,
    // Ask hands the words over for the person to copy; only the page's own press copies them (D-398).
    reason: format === "text" ? (via === "ask" ? `Made ${what(choice, count, words, sentTo)} as text to copy` : `Copied ${what(choice, count, words, sentTo)} as text`) : `Downloaded ${what(choice, count, words, sentTo)} as ${FORMAT_WORDS[format]}`,
    related_object_type: "rfp",
    related_object_id: rfp_id,
    metadata: { group: choice.group, open_only: choice.open, file: choice.file, format, gates: count, gate_ids: ids, key, ...(choice.send ? { send_id: choice.send.send_id, department_id: choice.send.department_id } : {}) },
  });
}

export function parseChoice(params: URLSearchParams): ExportChoice | null {
  const group = params.get("group");
  if (group && !(EXPERT_GROUPS as readonly string[]).includes(group)) return null;
  const file = params.get("file");
  if (file && !/^[A-Za-z0-9_-]{1,80}$/.test(file)) return null;
  // D-409: one send to a department, by its ids; both or neither.
  const send = params.get("send");
  const department = params.get("department");
  const ID = /^[A-Za-z0-9-]{1,64}$/;
  if (send || department) {
    if (!send || !department || !ID.test(send) || !ID.test(department)) return null;
    return { group: null, open: false, file: null, send: { send_id: send, department_id: department } };
  }
  return { group: (group as ExpertGroup) || null, open: params.get("gates") !== "every", file: file || null };
}

/** A choice sent from the page, checked as `parseChoice` checks a link's. */
export function cleanChoice(x: unknown): ExportChoice | null {
  if (!x || typeof x !== "object") return null;
  const c = x as Record<string, unknown>;
  const params = new URLSearchParams();
  if (typeof c.group === "string" && c.group) params.set("group", c.group);
  if (typeof c.file === "string" && c.file) params.set("file", c.file);
  if (c.open === false) params.set("gates", "every");
  return parseChoice(params);
}
