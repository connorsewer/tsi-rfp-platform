import { desc, inArray } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { zoho_rfp_records } from "@/lib/domain/schema";
import { isAwaiting, isLive, WENT_OUT_STATES } from "./lifecycle";
import { workedRfpIds } from "./worked";
import { placeZohoRecord } from "./zoho-import";

/**
 * D-497 (B17). The CRM never moves an RFP the team works on. When its record says more than Signet does,
 * this says what, and Today asks a person to record it (or not). Nothing here writes.
 *
 * - `went_out`: the CRM says the bid was submitted (or won or lost) while Signet still has it open.
 * - `passed`: the CRM says TSI passed while Signet still has it open.
 * - `won` / `lost`: Signet has it sent, and the CRM has the result.
 */
export type CrmWord = "went_out" | "passed" | "won" | "lost";

/**
 * What the CRM says, in Signet's own words. The CRM's Status and Disposition are typed by people outside
 * Signet, so they are read here and never shown or passed to Ask as they are (AGENTS.md rule 6).
 */
export const CRM_WORDS: Record<CrmWord, string> = { went_out: "submitted", passed: "passed", won: "won", lost: "lost" };

/** "The CRM says it was submitted", "The CRM says TSI passed": one sentence, without the full stop. */
export const crmSentence = (word: CrmWord): string => (word === "passed" ? "The CRM says TSI passed" : `The CRM says it was ${CRM_WORDS[word]}`);

export interface CrmSays {
  word: CrmWord;
  /** `CRM_WORDS[word]`. */
  said: string;
}

type RfpState = { rfp_id: string; lifecycle_state: string };

/** What the CRM's Status and Disposition say that an RFP in `state` does not. Pure. */
export function crmWordFor(state: string, record: { status: string | null; disposition: string | null }): CrmWord | null {
  const p = placeZohoRecord(record);
  if (!p) return null;
  if (isLive(state)) {
    if (WENT_OUT_STATES.has(p.lifecycle_state)) return "went_out";
    if (p.lifecycle_state === "no_pursue_closed") return "passed";
    return null;
  }
  if (isAwaiting(state) && (p.final_outcome === "won" || p.final_outcome === "lost")) return p.final_outcome;
  return null;
}

/** For these RFPs, the worked ones whose CRM record says more than Signet does. */
export function crmSays(db: Db, rfps: readonly RfpState[]): Map<string, CrmSays> {
  const out = new Map<string, CrmSays>();
  const ids = rfps.map((r) => r.rfp_id);
  if (!ids.length) return out;
  const latest = new Map<string, { status: string | null; disposition: string | null }>();
  for (const r of db
    .select({ rfp_id: zoho_rfp_records.rfp_id, status: zoho_rfp_records.status, disposition: zoho_rfp_records.disposition })
    .from(zoho_rfp_records)
    .where(inArray(zoho_rfp_records.rfp_id, ids))
    .orderBy(desc(zoho_rfp_records.imported_at))
    .all()) {
    if (!latest.has(r.rfp_id)) latest.set(r.rfp_id, r);
  }
  if (!latest.size) return out;
  const worked = workedRfpIds(db, [...latest.keys()]);
  for (const rfp of rfps) {
    const record = latest.get(rfp.rfp_id);
    if (!record || !worked.has(rfp.rfp_id)) continue;
    const word = crmWordFor(rfp.lifecycle_state, record);
    if (word) out.set(rfp.rfp_id, { word, said: CRM_WORDS[word] });
  }
  return out;
}
