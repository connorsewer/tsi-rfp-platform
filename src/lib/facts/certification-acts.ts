import type { Principal } from "@/lib/actions/principal";
import type { Db } from "@/lib/domain/db";
import { facts_registry } from "@/lib/domain/schema";
import { addFact, changeFactValue, type FactActResult } from "./stewardship";
import { rereadStandard } from "@/lib/library/fact-links";
import { certificationProblem, certificationText, factForStandard, NOT_IN_US_SET, standardFor, type CertificationFields } from "./certification";
import { setCompanyValue, type CompanyValueResult } from "./company-value";
import { companyName, type CertificationCompany } from "./resolve";

/**
 * D-553. Set where TSI stands on one standard: its status, version and valid-through day, with the
 * words written from them. The first time for a standard it adds the fact; after that it changes it
 * through `changeFactValue`, so Undo, the confirm it records and the answers read again are the same as
 * for any fact. Nothing here blocks a bid: a status is a record the check reads (D-545).
 */
export function setCertification(
  db: Db,
  input: CertificationFields & { standard: string; note?: string | null; where: string; owner_id?: string | null; actor_id: string; confirm?: boolean; reread?: boolean },
): FactActResult {
  const standard = standardFor(input.standard);
  if (!standard) return { ok: false, message: "Choose a standard Signet knows, such as PCI DSS or ISO 27001." };
  const fields: CertificationFields = { status: input.status, version: standard.versioned ? input.version?.trim() || null : null, valid_through: input.valid_through || null };
  const refused = certificationProblem(fields);
  if (refused) return { ok: false, message: refused };
  const value_text = certificationText(standard, fields, input.note);
  const fact_id = factForStandard(db, standard.key);
  if (fact_id) return changeFactValue(db, { fact_id, value_text, where: input.where, actor_id: input.actor_id, certification: fields });
  const added = addFact(db, { label: standard.name, value_text, where: input.where, owner_id: input.owner_id ?? null, actor_id: input.actor_id, confirm: input.confirm, certification: { standard: standard.key, ...fields } });
  if (!added.ok || input.reread === false) return added;
  // M2: the answers that name it were flagged "not on the list"; they are read against it now, model-free.
  const { answers } = rereadStandard(db, standard.mention);
  return answers ? { ...added, message: `${added.message} ${answers === 1 ? "1 library answer was" : `${answers} library answers were`} read again.` } : added;
}

/**
 * D-602. Set where one company that keeps its own set (TSI Canada) stands on one standard. It is that
 * company's value of the standard's one fact (`setCompanyValue`), so it has the same Undo and reads that
 * company's answers again. A standard with no fact yet gets one with no TSI U.S. position: nobody is made
 * to invent one (Design MUST 1). Its registry words say so, and TSI's set does not have it.
 */
export function setCompanyCertification(
  db: Db,
  principal: Pick<Principal, "actor_id" | "correlation_id" | "via">,
  input: CertificationFields & { company: CertificationCompany; standard: string; note?: string | null; where: string },
): CompanyValueResult {
  const standard = standardFor(input.standard);
  if (!standard) return { ok: false, message: "Choose a standard Signet knows, such as PCI DSS or ISO 27001." };
  const fields: CertificationFields = { status: input.status, version: standard.versioned ? input.version?.trim() || null : null, valid_through: input.valid_through || null };
  const refused = certificationProblem(fields);
  if (refused) return { ok: false, message: refused };
  const value = { company: input.company, value_text: certificationText(standard, fields, input.note), where: input.where, certification: { standard: standard.key, ...fields } };
  const fact_id = factForStandard(db, standard.key);
  if (fact_id) return setCompanyValue(db, principal, { fact_id, ...value });
  const added = addFact(db, { label: standard.name, value_text: NOT_IN_US_SET, where: input.where, owner_id: null, actor_id: principal.actor_id, confirm: false });
  if (!added.ok || !added.fact_id) return { ok: false, message: added.message };
  const set = setCompanyValue(db, principal, { fact_id: added.fact_id, ...value });
  if (!set.ok) return set;
  // M2: the answers that name it were flagged as not in the set; they are read against it now, model-free.
  rereadStandard(db, standard.mention);
  return { ...set, message: `Added ${standard.name} for ${companyName(input.company)}.`, fact_id: added.fact_id };
}

/**
 * D-553 (question A). The seven facts that replace the one-line list: the list as it stood, one fact
 * each, HITRUST kept as "not held" so the check keeps flagging it. The PCI level stays out until the
 * keeper gives it. The keeper confirms each one on Facts.
 */
export const SEED_CERTIFICATIONS: ReadonlyArray<CertificationFields & { standard: string }> = [
  { standard: "soc_2", status: "held", version: null, valid_through: null },
  { standard: "pci_dss", status: "held", version: "4.0", valid_through: null },
  { standard: "hipaa", status: "held", version: null, valid_through: null },
  { standard: "fisma", status: "held", version: null, valid_through: null },
  { standard: "nist_csf", status: "held", version: "2.0", valid_through: null },
  { standard: "iso_27001", status: "aligned", version: null, valid_through: null },
  { standard: "hitrust", status: "not_held", version: null, valid_through: null },
];

export interface SeedLine {
  standard: string;
  /** What happens: added, already kept (left as it is), or refused with why. */
  outcome: "add" | "kept" | "refused";
  value_text: string;
  why?: string;
}

/**
 * What seeding would do, and with `apply`, does it: each standard with no fact yet is added through
 * `setCertification`, unconfirmed, kept by `owner_id`. A standard that already has a fact is left as
 * it is, so running it twice changes nothing. A name another fact already has is refused, not merged.
 */
export function seedCertifications(db: Db, input: { owner_id: string | null; actor_id: string; apply: boolean }): SeedLine[] {
  const lines = seedLines(db, input);
  // Once every fact is in, the answers that name each one are read against the whole set (model-free).
  if (input.apply) for (const c of SEED_CERTIFICATIONS) rereadStandard(db, standardFor(c.standard)!.mention);
  return lines;
}

function seedLines(db: Db, input: { owner_id: string | null; actor_id: string; apply: boolean }): SeedLine[] {
  return SEED_CERTIFICATIONS.map((c) => {
    const standard = standardFor(c.standard)!;
    const value_text = certificationText(standard, c);
    if (factForStandard(db, c.standard)) return { standard: standard.name, outcome: "kept", value_text };
    if (!input.apply) {
      const clash = db.select({ label: facts_registry.label }).from(facts_registry).all().find((f) => f.label.toLowerCase() === standard.name.toLowerCase());
      return clash ? { standard: standard.name, outcome: "refused", value_text, why: `The registry already has "${clash.label}".` } : { standard: standard.name, outcome: "add", value_text };
    }
    const r = setCertification(db, { ...c, where: "From the Certifications list as it stood on Nov 18, 2026.", owner_id: input.owner_id, actor_id: input.actor_id, confirm: false, reread: false });
    return r.ok ? { standard: standard.name, outcome: "add", value_text } : { standard: standard.name, outcome: "refused", value_text, why: r.message };
  });
}
