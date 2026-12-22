import path from "node:path";
import type { Entity, LineOfBusiness } from "@/lib/domain/enums";

/**
 * D-177. Nikki's proposal templates (RFP Templates pack, 23 Jul 2026; UAS 4 Aug 2026), named by the
 * line of business each one is for. Every template shares the TSI Style Template's styles and the
 * same seven parts: cover (a light editorial one and a dark full-bleed one), letter of transmittal,
 * table of contents, executive summary, proposal response, appendices and a closing page.
 *
 * The files live in `assets/proposal-templates/`. Their TSI styles come from the TSI Style Template
 * (D-653, `npm run styles:sync`); the rest of each file is read, never changed. A new version of a
 * template replaces its file there; the fill finds its parts by their styles and [bracketed]
 * placeholders, not by position, so a re-saved template keeps working.
 */

export const TEMPLATE_IDS = ["tsi", "debtnext", "tsi_canada", "vetvantage", "uas"] as const;
export type TemplateId = (typeof TEMPLATE_IDS)[number];

export const COVERS = ["editorial", "full_bleed"] as const;
export type Cover = (typeof COVERS)[number];

/** Sub-brand lockups for the TSI template's light cover (tsico.com brand guidelines, Sub-brand lockups). */
export const LOCKUPS = ["tsi", "arm", "hcrcm", "cxbpo"] as const;
export type Lockup = (typeof LOCKUPS)[number];
export const LOCKUP_LABEL: Record<Lockup, string> = { tsi: "TSI", arm: "TSI ARM", hcrcm: "TSI Healthcare RCM", cxbpo: "TSI CX BPO" };

export interface Signer {
  name: string;
  /** The title line under the name. Empty when nobody has told us yet: the letter keeps "[Title]". */
  title: string;
  /** Who usually signs for which line of business. */
  note?: string;
}

export interface ProposalTemplate {
  id: TemplateId;
  /** Named by the line of business it is for. */
  label: string;
  /** The company the proposal speaks for, as the template's own words name it. */
  brand: string;
  /** D-414. The company's full name as the letter's first sentence writes it: "On behalf of <company>, …". */
  company: string;
  file: string;
  /** Who signs by default, with their title as it should read. */
  signer: Signer;
  /** The signature as the template's file prints it, so the fill can find and swap its lines. */
  written: { name: string; title: string };
  /** Others who may sign instead. Picking one swaps the name and title lines; the address stays. */
  otherSigners: Signer[];
  lockups: boolean;
  /** The company's full name as the letter first writes it, and the short name every later line uses: "Transworld Systems Inc. (TSI)". */
  introduces?: { name: string; short: string };
}

export const TEMPLATES: Record<TemplateId, ProposalTemplate> = {
  tsi: {
    id: "tsi",
    label: "TSI · ARM, Healthcare RCM and CX BPO",
    brand: "TSI",
    company: "Transworld Systems Inc.",
    file: "tsi-master.dotx",
    signer: { name: "Joel Petersen", title: "President, Transworld Systems Inc." },
    written: { name: "Joel Petersen", title: "President, Transworld Systems Inc." },
    otherSigners: [
      { name: "Jeff Mersmann", title: "President, TSI", note: "ARM" },
      { name: "Angela Armstrong", title: "Executive Vice President, TSI Healthcare", note: "Healthcare RCM" },
      { name: "Thad Rooney", title: "Executive Vice President, TSI CXBPO", note: "CX BPO" },
    ],
    lockups: true,
    introduces: { name: "Transworld Systems Inc.", short: "TSI" },
  },
  debtnext: { id: "debtnext", label: "DebtNext", brand: "DebtNext", company: "DebtNext Software, LLC", file: "debtnext.dotx", signer: { name: "Paul Goske", title: "President, DebtNext Software" }, written: { name: "Paul Goske", title: "President, DebtNext Software" }, otherSigners: [], lockups: false },
  tsi_canada: { id: "tsi_canada", label: "TSI Canada", brand: "TSI Canada", company: "Transworld Systems Inc. (Canada)", file: "tsi-canada.dotx", signer: { name: "Wayne Shapley", title: "President" }, written: { name: "Wayne Shapley", title: "President" }, otherSigners: [], lockups: false },
  vetvantage: { id: "vetvantage", label: "VetVantage", brand: "VetVantage", company: "VetVantage, LLC.", file: "vetvantage.dotx", signer: { name: "Corey Gabler", title: "Managing Member" }, written: { name: "Corey Gabler", title: "Managing Member" }, otherSigners: [], lockups: false },
  uas: { id: "uas", label: "UAS · Loan servicing", brand: "UAS", company: "University Accounting Service, LLC", file: "uas.dotx", signer: { name: "Patty Peterson", title: "Executive Vice President, UAS" }, written: { name: "Patty Peterson", title: "President, UAS (a TSI company)" }, otherSigners: [], lockups: false, introduces: { name: "University Accounting Service, LLC", short: "UAS" } },
};

export const templatePath = (id: TemplateId) => path.join(process.cwd(), "assets", "proposal-templates", TEMPLATES[id].file);
export const lockupPath = (l: Exclude<Lockup, "tsi">) => path.join(process.cwd(), "assets", "proposal-templates", "lockups", `${l}.png`);

/** The template an RFP starts on: its entity first (the CRM's), then its line of business. */
export function defaultTemplate(rfp: { entity: Entity | null; line_of_business: LineOfBusiness }): TemplateId {
  const { entity, line_of_business: lob } = rfp;
  if (entity === "DEBTNEXT" || lob === "DEBTNEXT") return "debtnext";
  if (entity === "UAS" || lob === "LOAN_SERVICING") return "uas";
  if (entity === "VETVANTAGE" || lob === "VETVANTAGE") return "vetvantage";
  if (entity === "TSI_CANADA" || lob === "TSI_CANADA") return "tsi_canada";
  return "tsi";
}

/** The TSI template's cover logo for a line of business. */
export function defaultLockup(lob: LineOfBusiness): Lockup {
  return lob === "ARM" ? "arm" : lob === "HCRCM" ? "hcrcm" : lob === "CXBPO" ? "cxbpo" : "tsi";
}

export function signersFor(id: TemplateId): Signer[] {
  const t = TEMPLATES[id];
  return [t.signer, ...t.otherSigners];
}
