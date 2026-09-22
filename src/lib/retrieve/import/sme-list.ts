import ExcelJS from "exceljs";
import { cellText } from "@/lib/ingest/text/xlsx";

/**
 * SME and contributor list (WO-retrieve item 5). Row 1 is a title, row 2 is the
 * header, rows 3-56 are the 54 people (recon §6). The `Title ` header carries a
 * trailing space in the source, so headers are matched trimmed.
 *
 * `RFP Responsibility` is free text, so domains are keyword-mapped. The table
 * below is the whole mapping — edit it here, it is meant to be read by a human.
 */

export interface SmePerson {
  name: string;
  title: string | null;
  department: string | null;
  phone: string | null;
  email: string | null;
  rfp_responsibility: string | null;
  /** Content-taxonomy domains this person answers for, in taxonomy order. */
  domains: string[];
}

/** Content taxonomy domain -> phrases that mean it, matched against `RFP Responsibility` + `Department`. */
export const DOMAIN_KEYWORDS: Record<string, string[]> = {
  information_security: ["infosec", "data security", "it security", "security questionnaire", "security technical", "cyber", "security"],
  compliance: ["compliance", "complaint", "litigation history", "regulatory", "audit"],
  legal: ["legal", "terms and conditions", "contract", "insurance", "bonding", "notarization", "signature", "bankruptcy", "attorney"],
  finance: ["finance", "tax", "lockbox", "trust account", "financials", "dun & bradstreet", "third-party suppliers", "revenue"],
  pricing: ["pricing"],
  human_resources: ["hr", "adp", "headcount", "demographic", "eeo", "hiring", "recruiting", "background screening", "job description"],
  implementation: ["implementation", "project management", "pm questions", "integration", "supplier diversity", "subcontractor"],
  reporting_and_analytics: ["analytics", "statistics", "stats", "reports", "reporting", "facs data", "portfolio performance", "performance questions", "scorecard", "qa"],
  service_and_solution: ["operational", "operations", "client services", "call center", "crm", "collections", "payment processing", "process questions", "bpo", "it strategy", "it apps", "technical questions"],
  company_information: ["office location", "facility", "company", "marketing", "rfp lead", "rfp team", "oversees rfp", "sales", "first draft"],
  references: ["reference", "past performance", "client history"],
  attachments_and_certifications: ["certs", "certificate", "coi", "licensing", "licenses", "collection licenses", "attachments", "badge access"],
  training: ["training", "coaching", "onboarding"],
};

/** Domains whose keywords appear in the text, in taxonomy order. */
export function domainsFor(text: string): string[] {
  const t = text.toLowerCase();
  return Object.entries(DOMAIN_KEYWORDS)
    .filter(([, words]) => words.some((w) => t.includes(w)))
    .map(([domain]) => domain);
}

const FIELDS = ["Name", "Title", "Department", "Phone", "Email", "RFP Responsibility"] as const;

export async function readSmeList(file: string): Promise<SmePerson[]> {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(file);
  const sheet = workbook.worksheets[0];
  const people: SmePerson[] = [];
  let header: Map<string, number> | null = null;
  sheet.eachRow((row, rowNumber) => {
    const text = (i: number) => cellText(row.getCell(i)).trim();
    if (!header) {
      const found = new Map<string, number>();
      for (let i = 1; i <= row.cellCount; i++) {
        const name = FIELDS.find((f) => f.toLowerCase() === text(i).toLowerCase());
        if (name) found.set(name, i);
      }
      if (found.has("Name")) header = found;
      return;
    }
    void rowNumber;
    const at = (field: (typeof FIELDS)[number]) => {
      const i = header!.get(field);
      const v = i === undefined ? "" : text(i);
      return v === "" || v === "null" ? null : v;
    };
    const name = at("Name");
    if (!name) return;
    const responsibility = at("RFP Responsibility");
    const department = at("Department");
    people.push({
      name,
      title: at("Title"),
      department,
      phone: at("Phone"),
      email: at("Email"),
      rfp_responsibility: responsibility,
      domains: domainsFor([responsibility, department].filter(Boolean).join(" ")),
    });
  });
  return people;
}
