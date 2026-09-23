import ExcelJS from "exceljs";
import { cellText } from "@/lib/ingest/text/xlsx";
import type { LineOfBusiness } from "@/lib/domain/enums";
import { CONTENT_DOMAIN_KEYWORDS, domainTagsFor } from "../domains";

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
  /** By-person lists say only who is named; the import decides primary or contributor. */
  role: SmeRole;
  /** The subject area as the list words it, e.g. "PCI and SOC reports". */
  subject: string | null;
  line_of_business: LineOfBusiness | null;
}

export type SmeRole = "primary" | "backup" | "approver" | "contributor";

export interface SmeRoster {
  /**
   * by_person: v3, one row per person. by_subject: one row per subject area with its SME and
   * backup. by_role: the subject-area-first map, one row per person per subject with a role.
   */
  layout: "by_person" | "by_subject" | "by_role";
  contacts: SmeContact[];
  assignments: SmeAssignment[];
  /** People the list marks as leaving: the import ends their current ownership. */
  leaving: string[];
  /** Rows the reader couldn't use, and contacts missing a phone or email, in words. */
  warnings: string[];
}

/**
 * Header names, matched trimmed and case-blind. Three layouts are read:
 * - by person (v3 today): Name, Title, Department, Phone, Email, RFP Responsibility,
 *   optionally Backup, Backup Phone, Backup Email;
 * - by subject: Subject Area, SME, Title, Phone, Email, Backup, Backup Phone, Backup Email.
 *   One row per subject area;
 * - by role (Connor's subject area > department > team > person map): Subject Area, Covers,
 *   Library Domain, Segment, Department, Team, Person, Title, Role, Phone, Email, Flag. One row
 *   per person per subject; Role is Owner, Backup, Approver, Contributor or Routes to; a Flag
 *   of Leaving ends that person's ownership.
 * The first sheet with a recognisable header row is read, so a "Read me" sheet can come first.
 */
const HEADERS = {
  name: ["name", "sme", "sme name", "primary", "primary sme", "person"],
  subject: ["subject area", "subject", "topic", "area", "subject matter", "content area"],
  covers: ["covers", "what it covers"],
  domain: ["library domain", "domain"],
  segment: ["segment", "line of business"],
  title: ["title", "sme title"],
  department: ["department", "dept", "function/department"],
  team: ["team", "team/responsibility"],
  role: ["role"],
  phone: ["phone", "sme phone", "phone number"],
  email: ["email", "sme email", "e-mail"],
  responsibility: ["rfp responsibility", "responsibility", "responsibilities"],
  flag: ["flag", "status"],
  backup: ["backup", "backup name", "backup sme"],
  backup_title: ["backup title"],
  backup_phone: ["backup phone", "backup phone number"],
  backup_email: ["backup email", "backup e-mail"],
} as const;
type Field = keyof typeof HEADERS;

const clean = (v: string) => (["", "null", "n/a", "none", "tbd"].includes(v.toLowerCase()) ? null : v);

/** Role column words -> owner role. "Routes to" and anything else is not an owner. */
const ROLE_WORDS: Record<string, SmeRole> = {
  owner: "primary",
  primary: "primary",
  sme: "primary",
  backup: "backup",
  approver: "approver",
  contributor: "contributor",
};

/** Segment words -> line of business, only where the segment is one. Everything else is all lines. */
function lineOfBusinessFor(segment: string | null): LineOfBusiness | null {
  const s = (segment ?? "").toLowerCase();
  if (s.includes("canada")) return "TSI_CANADA";
  if (s.startsWith("healthcare")) return "HCRCM";
  if (s === "bpo") return "CXBPO";
  return null;
}

const KNOWN_DOMAINS = new Set([...Object.keys(DOMAIN_KEYWORDS), ...Object.keys(CONTENT_DOMAIN_KEYWORDS)]);

export async function readSmeRoster(file: string): Promise<SmeRoster> {
  const workbook = new ExcelJS.Workbook();
  if (file.toLowerCase().endsWith(".csv")) await workbook.csv.readFile(file);
  else await workbook.xlsx.readFile(file);
  const contacts = new Map<string, SmeContact>();
  const assignments: SmeAssignment[] = [];
  const warnings: string[] = [];
  const leaving = new Set<string>();

  // The first sheet whose header row names a person column.
  let sheet: ExcelJS.Worksheet | undefined;
  let header: Map<Field, number> | null = null;
  let headerRow = 0;
  for (const ws of workbook.worksheets) {
    ws.eachRow((row, rowNumber) => {
      if (header) return;
      const found = new Map<Field, number>();
      for (let i = 1; i <= row.cellCount; i++) {
        const h = cellText(row.getCell(i)).trim().toLowerCase();
        const field = (Object.keys(HEADERS) as Field[]).find((f) => (HEADERS[f] as readonly string[]).includes(h));
        if (field && !found.has(field)) found.set(field, i);
      }
      if (found.has("name")) {
        header = found;
        headerRow = rowNumber;
      }
    });
    if (header) {
      sheet = ws;
      break;
    }
  }
  if (!sheet || !header) return { layout: "by_person", contacts: [], assignments, leaving: [], warnings: ["No sheet has a Name, SME or Person column."] };
  const cols: Map<Field, number> = header;
  const layout: SmeRoster["layout"] = cols.has("role") ? "by_role" : cols.has("subject") ? "by_subject" : "by_person";

  const addContact = (c: SmeContact) => {
    const key = c.name.toLowerCase();
    const had = contacts.get(key);
    if (!had) contacts.set(key, c);
    else for (const k of ["title", "department", "phone", "email", "rfp_responsibility"] as const) had[k] ??= c[k];
  };
  const domainsOf = (rowNumber: number, listed: string | null, topicText: string, label: string): string[] => {
    // A Library Domain column wins: a known key is used as is, anything else ("not RFP content") means none.
    if (listed) return KNOWN_DOMAINS.has(listed) ? [listed] : [];
    // The SME table first; a subject area it doesn't know falls back to the library's own keyword table.
    const smeDomains = domainsFor(topicText);
    const domains = smeDomains.length ? smeDomains : domainTagsFor("", topicText);
    if (!domains.length) warnings.push(`Row ${rowNumber}: couldn't place "${label}" under a library topic.`);
    return domains;
  };
  // by_role: what each subject area has, for the gap list at the end.
  const coverage = new Map<string, { owner: boolean; backup: boolean; rfp: boolean; leaving: string[] }>();

  sheet.eachRow((row, rowNumber) => {
    if (rowNumber <= headerRow) return;
    const at = (f: Field) => {
      const i = cols.get(f);
      return i === undefined ? null : clean(cellText(row.getCell(i)).trim());
    };
    const rawName = at("name");
    // "(not on list)" and the like hold a place for someone who isn't named yet.
    const name = rawName && !/^\(.*\)$/.test(rawName) ? rawName : null;
    const subject = layout === "by_person" ? null : at("subject");

    if (layout === "by_role") {
      const roleWord = (at("role") ?? "").toLowerCase();
      const role = ROLE_WORDS[roleWord];
      if (!role) return; // "Routes to": someone requests are passed to, not an owner.
      const segment = at("segment");
      const covers = at("covers");
      const area = [subject, segment && segment.toLowerCase() !== "all" ? segment : null].filter(Boolean).join(", ") || null;
      const key = area ?? covers ?? `row ${rowNumber}`;
      const cov = coverage.get(key) ?? { owner: false, backup: false, rfp: false, leaving: [] };
      coverage.set(key, cov);
      if (!name) {
        if (role === "primary") {
          warnings.push(`Row ${rowNumber}: "${covers ?? key}" has no named owner.`);
          cov.rfp = true;
        }
        return;
      }
      if ((at("flag") ?? "").toLowerCase() === "leaving") {
        leaving.add(name);
        cov.leaving.push(name);
        return;
      }
      if (role === "primary") cov.owner = true;
      if (role === "backup") cov.backup = true;
      const department = [at("department"), at("team")].filter((v, i, all) => v && all.indexOf(v) === i).join(" / ") || null;
      addContact({ name, title: at("title"), department, phone: at("phone"), email: at("email"), rfp_responsibility: covers ?? subject });
      const subjectLabel = [subject, covers].filter(Boolean).join(": ") || null;
      for (const domain of domainsOf(rowNumber, at("domain"), [subject, covers].filter(Boolean).join(" "), covers ?? key)) {
        cov.rfp = true;
        assignments.push({ name, email: at("email"), domain, role, subject: subjectLabel, line_of_business: lineOfBusinessFor(segment) });
      }
      return;
    }

    if (!name) {
      if (subject) warnings.push(`Row ${rowNumber}: "${subject}" has no SME.`);
      return;
    }
    const responsibility = at("responsibility");
    const department = at("department");
    const primary: SmeContact = { name, title: at("title"), department, phone: at("phone"), email: at("email"), rfp_responsibility: responsibility ?? subject };
    addContact(primary);
    const topicText = [subject, responsibility, layout === "by_person" ? department : null].filter(Boolean).join(" ");
    const domains = domainsOf(rowNumber, at("domain"), topicText, subject ?? responsibility ?? name);
    for (const domain of domains) assignments.push({ name, email: primary.email, domain, role: "primary", subject, line_of_business: null });

    const backupName = at("backup");
    if (backupName) {
      const backup: SmeContact = { name: backupName, title: at("backup_title"), department: null, phone: at("backup_phone"), email: at("backup_email"), rfp_responsibility: subject ? `Backup for ${subject}` : null };
      addContact(backup);
      for (const domain of domains) assignments.push({ name: backupName, email: backup.email, domain, role: "backup", subject, line_of_business: null });
    } else if (layout === "by_subject") warnings.push(`Row ${rowNumber}: "${subject ?? name}" has no backup.`);
  });

  for (const [area, cov] of coverage) {
    if (cov.leaving.length) warnings.push(`${area}: ${cov.leaving.join(" and ")} ${cov.leaving.length > 1 ? "are" : "is"} leaving${cov.owner ? "" : ", so it needs a new owner"}.`);
    // An area that answers no RFP content (internal tools) needs no backup.
    if (!cov.backup && cov.rfp) warnings.push(`${area} has no backup.`);
  }
  for (const c of contacts.values()) {
    const gaps = [c.phone ? null : "phone", c.email ? null : "email"].filter(Boolean);
    if (gaps.length) warnings.push(`${c.name} has no ${gaps.join(" or ")}.`);
  }
  return { layout, contacts: [...contacts.values()], assignments, leaving: [...leaving], warnings };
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
