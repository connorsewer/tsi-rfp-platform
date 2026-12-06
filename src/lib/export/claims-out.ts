import type { Db } from "@/lib/domain/db";
import { certificationsForRfp } from "@/lib/governance/certifications-fact";
import { certificationCheck } from "@/lib/governance/certifications";
import { rowNames } from "@/lib/extract/row-name";
import { proseText } from "@/lib/text/rich";
import { answersOut } from "./answers-out";

/** One answer going out that claims a certification TSI does not hold. */
export interface ClaimOut {
  requirement_id: string;
  /** The row as people see it. */
  ref: string;
  /** The claim's own words, as the check found them. */
  claims: string[];
}

/**
 * D-611. Every answer going out (D-565: approved or not), read for certification claims now, against the Facts of this
 * RFP's company. The flags stored on a version are not enough: they are missing when the AI checks failed (the free
 * check runs after them), and the buyer's spreadsheet and the branded proposal never show flags. Approval already reads
 * the words fresh; this is the same read for the versions nobody approved. A record on the Send checklist, never a stop (D-545).
 */
export function certificationClaimsOut(db: Db, rfp_id: string): { company: string; claims: ClaimOut[] } {
  const held = certificationsForRfp(db, rfp_id);
  // D-602: a TSI Canada bid reads TSI Canada's set, and the row names it.
  const company = held.of ?? "TSI";
  const out = answersOut(db, rfp_id);
  if (!out.size) return { company, claims: [] };
  const names = rowNames(db, rfp_id);
  const claims = [...out].flatMap(([requirement_id, a]) => {
    const claims = [...new Set(certificationCheck(proseText(a.response_text), held).filter((f) => f.verdict === "blocked").map((f) => f.claim_text.replace(/[.\s]+$/, "")))];
    return claims.length ? [{ requirement_id, ref: names.get(requirement_id) ?? "an answer", claims }] : [];
  });
  return { company, claims };
}
