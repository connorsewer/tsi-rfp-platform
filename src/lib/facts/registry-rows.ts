import type { Db } from "@/lib/domain/db";
import { factsInForce, proofOf } from "@/lib/governance/registry";
import { disagreeingAnswers, factLinkCounts } from "@/lib/library/fact-links";
import type { RegistryRow } from "./registry-list";
import { factStewardship } from "./stewardship";
import { certificationStandards, certificationsShown, companyCertificationsShown } from "./certification";
import { companyName, OWN_CERTIFICATION_SETS, type CertificationCompany } from "./resolve";
import { CERTIFICATIONS_LABEL } from "@/lib/governance/certifications-fact";

/** Library › Facts's rows: every registry fact with its proof, its library answers and who keeps it (D-101). Its CSV reads the same (D-534). */
export function libraryFactRows(db: Db, now = Date.now()): RegistryRow[] {
  const library = factLinkCounts(db);
  const disagreeing = disagreeingAnswers(db);
  const steward = factStewardship(db, now);
  const certs = certificationsShown(db);
  const standards = certificationStandards(db);
  // D-602: a certification's row counts only the answers that read TSI's (U.S.) set; TSI Canada's rows count their own.
  const usLinks = standards.size ? factLinkCounts(db, "TSI") : library;
  const usDisagreeing = standards.size ? disagreeingAnswers(db, "TSI") : disagreeing;
  return factsInForce(db).map((r) => ({
    ...r,
    proof: proofOf(r),
    used: [],
    library: (standards.has(r.fact_id) ? usLinks : library).get(r.fact_id),
    disagreeing: (standards.has(r.fact_id) ? usDisagreeing : disagreeing).get(r.fact_id),
    steward: steward.get(r.fact_id)!,
    ...(certs.has(r.fact_id) ? { certification: certs.get(r.fact_id) } : standards.has(r.fact_id) ? { certification_elsewhere: true as const } : {}),
    ...(r.label === CERTIFICATIONS_LABEL ? { certification_list: true as const } : {}),
  }));
}

/** D-602. A company's own certification set (TSI Canada) as Library › Facts lists it: one row per position, on the fact's row. */
export interface CertificationSetRows {
  company: CertificationCompany;
  name: string;
  rows: RegistryRow[];
  /** The standards TSI's U.S. set has and this set does not. */
  missing: string[];
}

export function certificationSetRows(db: Db, rows: readonly RegistryRow[]): CertificationSetRows[] {
  const us = rows.filter((r) => r.certification);
  return OWN_CERTIFICATION_SETS.map((company) => {
    const shown = companyCertificationsShown(db, company);
    const name = companyName(company);
    const links = factLinkCounts(db, company);
    const disagreeing = disagreeingAnswers(db, company);
    return {
      company,
      name,
      rows: rows.flatMap((r) => {
        const position = shown.get(r.fact_id);
        return position ? [{ ...r, certification: position, certification_elsewhere: undefined, library: links.get(r.fact_id), disagreeing: disagreeing.get(r.fact_id), set: { company, name, position } }] : [];
      }),
      missing: us.filter((r) => !shown.has(r.fact_id)).map((r) => r.certification!.name),
    };
  });
}
