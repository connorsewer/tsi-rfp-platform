import { eq } from "drizzle-orm";
import ExcelJS from "exceljs";
import { rfpShortName } from "@/lib/rfp/short-name";
import type { Db } from "@/lib/domain/db";
import { latestResponses } from "@/lib/domain/latest-version";
import { requirements, rfp_opportunities } from "@/lib/domain/schema";
import { proseText } from "@/lib/text/rich";
import { withoutMarkers } from "@/lib/export/word-tags";
import { contractTerms, positionOf, type Position } from "./contract-positions";
import { isApprovedStatus } from "@/lib/review/approved";

/**
 * D-121. The contract exceptions table many RFPs ask for, prepared instead of typed. Each
 * contract term in this RFP gets a row with the position proposed for it: this response's own
 * answer when there is one, else the position TSI last took on the same term (D-036), with
 * where that came from. Exception or not stays legal's call: the proposed column says
 * "proposed", and the decision columns are left blank for legal to fill.
 */

export interface ExceptionRow {
  ref: string;
  term: string;
  requirement: string;
  proposed: Position | null;
  position: string;
  basis: string;
}

const PROPOSED: Record<Position, string> = { exception: "Exception (proposed)", accepted: "No exception (proposed)", stated: "Legal to decide" };
const ended = (o: string | null) => (o === "won" ? ", won" : o === "lost" ? ", lost" : "");

export function exceptionRows(db: Db, rfp_id: string): ExceptionRow[] {
  const terms = contractTerms(db, rfp_id);
  if (!terms.length) return [];
  const here = latestResponses(db, rfp_id);
  const elsewhere = new Map<string, ReturnType<typeof latestResponses>>();
  const answersOf = (id: string) => elsewhere.get(id) ?? elsewhere.set(id, latestResponses(db, id)).get(id)!;
  return terms.map((t) => {
    const r = db.select({ text: requirements.requirement_text }).from(requirements).where(eq(requirements.requirement_id, t.requirement_id)).get();
    const base = { ref: t.label ?? "", term: t.clause.label, requirement: r?.text ?? "" };
    const own = here.get(t.requirement_id);
    const ownText = own ? proseText(withoutMarkers(own.response_text)).trim() : "";
    if (ownText) {
      const approved = isApprovedStatus(own!.status);
      return { ...base, proposed: positionOf(ownText, db), position: ownText, basis: approved ? "This response, approved" : "This response, not approved yet" };
    }
    if (t.last) {
      const past = answersOf(t.last.rfp_id).get(t.last.requirement_id);
      const text = past ? proseText(withoutMarkers(past.response_text)).trim() : t.last.excerpt;
      const times = t.exceptions > 0 ? `; an exception ${t.exceptions === 1 ? "once" : `${t.exceptions} times`} in ${t.earlier}` : "";
      return {
        ...base,
        proposed: t.last.position,
        position: text,
        basis: `As on ${t.last.rfp_label}${t.last.label ? ` ${t.last.label}` : ""}${t.last.approved_by ? `, approved by ${t.last.approved_by}` : ""}${ended(t.last.outcome)}${times}`,
      };
    }
    return { ...base, proposed: null, position: "", basis: "TSI has not taken a position on this term before" };
  });
}

/** The table as a workbook, with the decision columns empty for legal. */
export async function exceptionsWorkbook(db: Db, rfp_id: string): Promise<{ buffer: Buffer; name: string }> {
  const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Contract exceptions");
  ws.columns = [
    { header: "Ref", key: "ref", width: 9 },
    { header: "Term", key: "term", width: 24 },
    { header: "RFP requirement", key: "requirement", width: 60 },
    { header: "Proposed", key: "proposed", width: 22 },
    { header: "Proposed position", key: "position", width: 70 },
    { header: "Where it comes from", key: "basis", width: 40 },
    { header: "Legal decision", key: "decision", width: 22 },
    { header: "Final wording", key: "wording", width: 50 },
  ];
  ws.getRow(1).font = { bold: true };
  ws.views = [{ state: "frozen", ySplit: 1 }];
  for (const r of exceptionRows(db, rfp_id)) {
    ws.addRow({ ...r, proposed: r.proposed ? PROPOSED[r.proposed] : "Legal to decide" }).alignment = { vertical: "top", wrapText: true };
  }
  const buffer = Buffer.from(await wb.xlsx.writeBuffer());
  const safe = (rfp ? rfpShortName(rfp) : "RFP").replace(/[\\/:*?"<>|]+/g, " ").trim().slice(0, 80);
  return { buffer, name: `${safe} - Contract exceptions.xlsx` };
}
