import ExcelJS from "exceljs";
import { cellText } from "@/lib/ingest/text/xlsx";
import { domainTagsFor } from "../domains";

/**
 * SME and contributor list (WO-retrieve item 5). Row 1 is a title, row 2 is the
 * header, rows 3-56 are the 54 people (recon §6). The `Title ` header carries a
 * trailing space in the source, so headers are matched trimmed.
 *
 * `RFP Responsibility` (or the `Subject Area` of the by-subject layout) is free text, so
 * domains are keyword-mapped. The table below is the whole mapping — edit it here, it is
 * meant to be read by a human. A row's `Backup` becomes a backup owner for the same domains.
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

/** One contact on the list: an SME, or a backup named on an SME's row. */
export interface SmeContact {
  name: string;
  title: string | null;
  department: string | null;
  phone: string | null;
  email: string | null;
  rfp_responsibility: string | null;
}

export interface SmeAssignment {
  /** Matches a contact by name (and email when the list gives one). */
  name: string;
  email: string | null;
  domain: string;
  role: "primary" | "backup";
  /** The subject area as the list words it, e.g. "PCI and SOC reports". */
  subject: string | null;
}

export interface SmeRoster {
  layout: "by_person" | "by_subject";
  contacts: SmeContact[];
  assignments: SmeAssignment[];
  /** Rows the reader couldn't use, and contacts missing a phone or email, in words. */
  warnings: string[];
}

/**
 * Header names, matched trimmed and case-blind. Two layouts are read:
 * - by person (v3 today): Name, Title, Department, Phone, Email, RFP Responsibility,
 *   optionally Backup, Backup Phone, Backup Email;
 * - by subject (the layout Joana's cleanup moves to): Subject Area, SME, Title, Phone,
 *   Email, Backup, Backup Phone, Backup Email. One row per subject area.
 */
const HEADERS = {
  name: ["name", "sme", "sme name", "primary", "primary sme"],
  subject: ["subject area", "subject", "topic", "area", "subject matter"],
  title: ["title", "sme title"],
  department: ["department", "dept"],
  phone: ["phone", "sme phone", "phone number"],
  email: ["email", "sme email", "e-mail"],
  responsibility: ["rfp responsibility", "responsibility", "responsibilities"],
  backup: ["backup", "backup name", "backup sme"],
  backup_title: ["backup title"],
  backup_phone: ["backup phone", "backup phone number"],
  backup_email: ["backup email", "backup e-mail"],
} as const;
type Field = keyof typeof HEADERS;

const clean = (v: string) => (v === "" || v.toLowerCase() === "null" || v.toLowerCase() === "n/a" ? null : v);

export async function readSmeRoster(file: string): Promise<SmeRoster> {
  const workbook = new ExcelJS.Workbook();
  if (file.toLowerCase().endsWith(".csv")) await workbook.csv.readFile(file);
  else await workbook.xlsx.readFile(file);
  const sheet = workbook.worksheets[0];
  const contacts = new Map<string, SmeContact>();
  const assignments: SmeAssignment[] = [];
  const warnings: string[] = [];
  let header: Map<Field, number> | null = null;
  let layout: SmeRoster["layout"] = "by_person";

  const addContact = (c: SmeContact) => {
    const key = c.name.toLowerCase();
    const had = contacts.get(key);
    if (!had) contacts.set(key, c);
    else for (const k of ["title", "department", "phone", "email", "rfp_responsibility"] as const) had[k] ??= c[k];
  };

  sheet.eachRow((row, rowNumber) => {
    const text = (i: number) => cellText(row.getCell(i)).trim();
    if (!header) {
      const found = new Map<Field, number>();
      for (let i = 1; i <= row.cellCount; i++) {
        const h = text(i).toLowerCase();
        const field = (Object.keys(HEADERS) as Field[]).find((f) => (HEADERS[f] as readonly string[]).includes(h));
        if (field && !found.has(field)) found.set(field, i);
      }
      if (found.has("name")) {
        header = found;
        layout = found.has("subject") ? "by_subject" : "by_person";
      }
      return;
    }
    const at = (f: Field) => {
      const i = header!.get(f);
      return i === undefined ? null : clean(text(i));
    };
    const name = at("name");
    const subject = layout === "by_subject" ? at("subject") : null;
    if (!name) {
      if (subject) warnings.push(`Row ${rowNumber}: "${subject}" has no SME.`);
      return;
    }
    const responsibility = at("responsibility");
    const department = at("department");
    const primary: SmeContact = { name, title: at("title"), department, phone: at("phone"), email: at("email"), rfp_responsibility: responsibility ?? subject };
    addContact(primary);
    const topicText = [subject, responsibility, layout === "by_person" ? department : null].filter(Boolean).join(" ");
    // The SME table first; a subject area it doesn't know falls back to the library's own keyword table.
    const smeDomains = domainsFor(topicText);
    const domains = smeDomains.length ? smeDomains : domainTagsFor("", topicText);
    if (!domains.length) warnings.push(`Row ${rowNumber}: couldn't place "${subject ?? responsibility ?? name}" under a library topic.`);
    for (const domain of domains) assignments.push({ name, email: primary.email, domain, role: "primary", subject });

    const backupName = at("backup");
    if (backupName) {
      const backup: SmeContact = { name: backupName, title: at("backup_title"), department: null, phone: at("backup_phone"), email: at("backup_email"), rfp_responsibility: subject ? `Backup for ${subject}` : null };
      addContact(backup);
      for (const domain of domains) assignments.push({ name: backupName, email: backup.email, domain, role: "backup", subject });
    } else if (layout === "by_subject") warnings.push(`Row ${rowNumber}: "${subject ?? name}" has no backup.`);
  });

  for (const c of contacts.values()) {
    const gaps = [c.phone ? null : "phone", c.email ? null : "email"].filter(Boolean);
    if (gaps.length) warnings.push(`${c.name} has no ${gaps.join(" or ")}.`);
  }
  return { layout, contacts: [...contacts.values()], assignments, warnings };
}

/** The v3 per-person view of the roster, as the first import read it. */
export async function readSmeList(file: string): Promise<SmePerson[]> {
  const roster = await readSmeRoster(file);
  return roster.contacts
    .filter((c) => roster.assignments.some((a) => a.name === c.name && a.role === "primary") || !roster.assignments.some((a) => a.name === c.name))
    .map((c) => ({
      ...c,
      domains: [...new Set(roster.assignments.filter((a) => a.name === c.name && a.role === "primary").map((a) => a.domain))],
    }));
}
