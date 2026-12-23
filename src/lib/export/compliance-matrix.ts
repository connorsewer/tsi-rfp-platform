import { and, asc, desc, eq, inArray } from "drizzle-orm";
import ExcelJS from "exceljs";
import type { Db } from "@/lib/domain/db";
import { latestResponses } from "@/lib/domain/latest-version";
import { requirement_gates, requirements, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { artifactLibraryStates } from "@/lib/library/artifact-match";
import { onlyWhen } from "@/lib/extract/listed-forms";
import { personnelStates } from "@/lib/library/key-personnel";
import { actorName } from "@/lib/shell/people";
import { plainText, rowsAsWords } from "@/lib/text/rich";
import { recordEvent } from "./paths";
import { textForMode } from "./word-tags";
import { labelFixer } from "@/lib/rfp/source-label";
import { peopleNames } from "@/lib/people/roster";
import { inDocumentOrder } from "@/lib/extract/outline";
import { outlineFiles, outlinePaths } from "@/lib/extract/rfp-outline";
import { keptAtOutline } from "@/lib/domain/revisions";
import { sectionGates } from "@/lib/review/section-gate";
import { isApprovedStatus } from "@/lib/review/approved";
import { rowName, rowNamer } from "@/lib/extract/row-name";

/**
 * D-030. The compliance matrix: every mandatory requirement and required document, where it
 * is met, the limit it has to fit, and whether it is met. Final QA can't be signed off while
 * a mandatory requirement row is open. Documents are listed too; the submission checklist
 * already blocks on them. It downloads as the matrix many solicitations ask for.
 */

export type MatrixState = "met" | "open" | "issue";

export interface MatrixRow {
  id: string;
  ref: string;
  requirement: string;
  type: "Question" | "Instruction" | "Document";
  /** Where the response meets it: a cell, an answer, a gate, a file. */
  where: string;
  /** "1,500 characters" or "10 pages"; null when the solicitation set none. */
  limit: string | null;
  state: MatrixState;
  /** Why it isn't met, or who met it. */
  note: string;
}

export interface Matrix {
  rows: MatrixRow[];
  met: number;
  /** Mandatory requirement rows (not documents) still open or in trouble: what blocks sign-off. */
  blocking: MatrixRow[];
}

const GATE_MET = new Set(["pass", "exception_approved", "equivalent_control_accepted", "not_a_gate"]);
const GATE_LABEL: Record<string, string> = {
  pass: "gate passed",
  exception_approved: "exception approved",
  equivalent_control_accepted: "equivalent control accepted",
  not_a_gate: "not a gate",
  fail: "gate failed",
  unresolved: "gate not decided",
};

const n = (x: number) => x.toLocaleString("en-US");
const limitOf = (r: { character_limit: number | null; page_limit: number | null }) =>
  [r.character_limit ? `${n(r.character_limit)} characters` : null, r.page_limit ? `${n(r.page_limit)} ${r.page_limit === 1 ? "page" : "pages"}` : null].filter(Boolean).join(", ") || null;

export function complianceMatrix(db: Db, rfp_id: string, now: Date = new Date()): Matrix {
  // Only what the rows below read: open work asks for the matrix after each press, and a long RFP has thousands of them.
  const reqs = db
    .select({
      requirement_id: requirements.requirement_id,
      kind: requirements.kind,
      requirement_text: requirements.requirement_text,
      answer_slot: requirements.answer_slot,
      character_limit: requirements.character_limit,
      page_limit: requirements.page_limit,
    })
    .from(requirements)
    .where(and(eq(requirements.rfp_id, rfp_id), eq(requirements.mandatory_level, "mandatory"), inArray(requirements.kind, ["question", "instruction"])))
    .orderBy(asc(requirements.ordinal))
    .all();
  const latest = latestResponses(db, rfp_id);
  const gates = new Map(db.select().from(requirement_gates).where(eq(requirement_gates.rfp_id, rfp_id)).all().map((g) => [g.requirement_id, g] as const));
  const roster = peopleNames(db);
  const confirmed = confirmations(db, rfp_id);

  const named = rowNamer(db, rfp_id);
  const cover = sectionCover(db, rfp_id);
  const rows: MatrixRow[] = reqs.map((r) => {
    const ref = named(r);
    const base = { id: r.requirement_id, ref, requirement: rowsAsWords(r.requirement_text), limit: limitOf(r) };
    if (r.kind === "question") {
      const a = latest.get(r.requirement_id);
      const where = r.answer_slot ? `${r.answer_slot.sheet}, cell ${r.answer_slot.cell}` : `Answer ${ref}`;
      if (!a) return { ...base, type: "Question", where, state: "open", note: "Not drafted" };
      if (!isApprovedStatus(a.status)) return { ...base, type: "Question", where, state: "open", note: "Not approved yet" };
      // D-060: counted as the buyer reads it, without formatting marks or citation markers.
      const shipped = textForMode(plainText(a.response_text), "s").length;
      if (r.character_limit && shipped > r.character_limit) {
        return { ...base, type: "Question", where, state: "issue", note: `${n(shipped - r.character_limit)} characters over the limit` };
      }
      return { ...base, type: "Question", where, state: "met", note: a.owner_approved_by ? `Approved by ${actorName(a.owner_approved_by, roster)}` : "Approved" };
    }
    const g = gates.get(r.requirement_id);
    const c = confirmed.get(r.requirement_id);
    if (g && g.final_disposition !== "unresolved") {
      const met = GATE_MET.has(g.final_disposition);
      return { ...base, type: "Instruction", where: "Triage › Requirements", state: met ? "met" : "issue", note: `${GATE_LABEL[g.final_disposition] ?? g.final_disposition}${g.decided_by ? `, ${actorName(g.decided_by, roster)}` : ""}` };
    }
    if (c && "how" in c) return { ...base, type: "Instruction", where: c.how, state: "met", note: `Confirmed by ${actorName(c.by, roster)}` };
    if (c) return { ...base, type: "Instruction", where: "Not yet shown", state: "open", note: c.reopened };
    // D-353: a row with no gate of its own is met by its section's gate row ("Accept <heading> as written").
    const s = g ? undefined : cover.get(r.requirement_id);
    const sg = s ? gates.get(s.gate_row) : undefined;
    if (s && sg && sg.final_disposition !== "not_a_gate") {
      const named = `"Accept ${s.words} as written"`;
      if (sg.final_disposition === "unresolved") return { ...base, type: "Instruction", where: "Not yet shown", state: "open", note: `Waits on the section's gate, ${named}` };
      const met = GATE_MET.has(sg.final_disposition);
      return { ...base, type: "Instruction", where: "Triage › Requirements", state: met ? "met" : "issue", note: `Section's gate ${named}: ${GATE_LABEL[sg.final_disposition] ?? sg.final_disposition}${sg.decided_by ? `, ${actorName(sg.decided_by, roster)}` : ""}` };
    }
    return { ...base, type: "Instruction", where: "Not yet shown", state: "open", note: g ? "Gate not decided" : "Nobody has confirmed how the response meets it" };
  });

  const personnel = personnelStates(db, rfp_id, now);
  for (const a of artifactLibraryStates(db, rfp_id, now)) {
    const team = personnel.get(a.required_artifact_id);
    const stale = team?.attached.filter((f) => f.state !== "current") ?? [];
    const outdated = a.attached && (a.attached.state === "expired" || a.attached.state === "replaced");
    const where = team?.attached.length ? team.attached.map((f) => f.person).join(", ") : a.attached ? a.attached.title : a.provided ? "Marked provided" : "Not provided";
    const state: MatrixState = !a.provided ? "open" : outdated || stale.length ? "issue" : "met";
    rows.push({
      id: a.required_artifact_id,
      ref: "Doc",
      requirement: a.name,
      type: "Document",
      where,
      limit: null,
      state,
      // D-150: one due on award or only in some case isn't missing from the bid.
      note: state === "open" ? (a.timing === "on_award" ? "Due on award, not with the bid" : a.timing === "only_if" ? `O${onlyWhen(a.condition).slice(1)}` : "Not provided") :state === "issue" ? "Out of date" : a.provided_by ? `Provided by ${actorName(a.provided_by, roster)}` : "Provided",
    });
  }

  return {
    rows,
    met: rows.filter((r) => r.state === "met").length,
    blocking: rows.filter((r) => r.type !== "Document" && r.state !== "met"),
  };
}

/**
 * D-353: the section gate row each row sits under, if any: the nearest heading above it that holds a row
 * "Accept <heading> as written" (D-312, D-353). That row's gate stands for the rows in its section.
 */
const sectionCover = (db: Db, rfp_id: string): ReadonlyMap<string, { gate_row: string; words: string }> =>
  // D-656: kept until the outline changes; which gate stands for a row does not depend on what was decided.
  keptAtOutline(db, "section_gates", rfp_id, () => {
    const fix = labelFixer(db, rfp_id);
    const found = sectionGates(inDocumentOrder(db, rfp_id), (x) => fix(x.source_label));
    const out = new Map<string, { gate_row: string; words: string }>();
    if (!found.size) return out;
    const paths = outlinePaths(db, rfp_id);
    // The outline runs on across files; a section's gate covers only rows from its heading's own file.
    const files = outlineFiles(db, rfp_id);
    const byHeading = new Map<string, { gate_row: string; words: string }>();
    for (const [id, words] of found) {
      const h = paths.get(id)?.at(-1);
      if (h && !byHeading.has(h)) byHeading.set(h, { gate_row: id, words });
    }
    for (const [id, path] of paths) {
      if (found.has(id)) continue;
      const near = path.findLast((h) => byHeading.has(h));
      const file = files.get(id);
      // A hand-added row has no file of its own: it is in the section it was put in.
      if (near && (!file || file === files.get(near))) out.set(id, byHeading.get(near)!);
    }
    return out;
  });

/** The latest confirmation per instruction: who said how the response meets it. D-130: an addendum reopening it since clears it. */
function confirmations(db: Db, rfp_id: string): Map<string, { by: string; how: string } | { reopened: string }> {
  const out = new Map<string, { by: string; how: string } | { reopened: string }>();
  const events = db
    .select()
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, rfp_id), inArray(workflow_events.event_type, ["requirement.compliance_confirmed", "requirement.compliance_reopened"])))
    .orderBy(desc(workflow_events.sequence))
    .all();
  for (const e of events) {
    if (!e.related_object_id || out.has(e.related_object_id)) continue;
    out.set(e.related_object_id, e.event_type === "requirement.compliance_reopened" ? { reopened: e.reason ?? "An addendum changed it." } : { by: e.actor_id, how: e.reason ?? "" });
  }
  return out;
}

/** A person says how the response meets a mandatory instruction. The words are the record. */
export function confirmInstruction(db: Db, input: { rfp_id: string; requirement_id: string; how: string; actor_id: string }): { ok: boolean; message: string } {
  const how = input.how.trim();
  if (!input.actor_id.trim()) return { ok: false, message: "Confirming needs a named person." };
  if (!how) return { ok: false, message: "Say where the response meets it, for example \"Cover letter, page 2\"." };
  const r = db.select().from(requirements).where(eq(requirements.requirement_id, input.requirement_id)).get();
  if (!r || r.rfp_id !== input.rfp_id || r.kind !== "instruction") return { ok: false, message: "That requirement is gone. Reload and try again." };
  recordEvent(db, {
    rfp_id: input.rfp_id,
    event_type: "requirement.compliance_confirmed",
    actor_type: "user",
    actor_id: input.actor_id,
    correlation_id: `compliance-${input.requirement_id}`,
    previous_state: r.status,
    new_state: "complete",
    reason: how,
    related_object_type: "requirement",
    related_object_id: r.requirement_id,
    metadata: { label: r.source_label },
  });
  db.update(requirements).set({ status: "complete" }).where(eq(requirements.requirement_id, r.requirement_id)).run();
  return { ok: true, message: `${rowName(db, r.requirement_id) ?? "That row"} confirmed.` };
}

/** The matrix as a workbook: one sheet, the columns a solicitation's own matrix usually has. */
export async function complianceWorkbook(db: Db, rfp_id: string): Promise<{ buffer: Buffer; name: string }> {
  const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  const { rows } = complianceMatrix(db, rfp_id);
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Mandatory requirements");
  ws.columns = [
    { header: "Ref", key: "ref", width: 9 },
    { header: "Requirement", key: "requirement", width: 70 },
    { header: "Type", key: "type", width: 12 },
    { header: "Where it is met", key: "where", width: 34 },
    { header: "Limit", key: "limit", width: 18 },
    { header: "Status", key: "status", width: 12 },
    { header: "Note", key: "note", width: 34 },
  ];
  ws.getRow(1).font = { bold: true };
  ws.views = [{ state: "frozen", ySplit: 1 }];
  for (const r of rows) {
    ws.addRow({ ...r, limit: r.limit ?? "", status: r.state === "met" ? "Met" : r.state === "issue" ? "Problem" : "Open" }).alignment = { vertical: "top", wrapText: true };
  }
  const buffer = Buffer.from(await wb.xlsx.writeBuffer());
  const safe = (rfp?.rfp_name ?? "RFP").replace(/[\\/:*?"<>|]+/g, " ").trim().slice(0, 80);
  return { buffer, name: `${safe} - Mandatory requirements.xlsx` };
}
