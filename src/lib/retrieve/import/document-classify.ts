import type { Shelf } from "@/lib/library/shelves";

/**
 * Reads what a SharePoint file is from its folder and filename alone: no model, no file
 * contents. The conventions (docs/LIBRARY-IMPORT.md) are the ones Joana's cleanup follows:
 * `<what it is> - <TSI or TSI Canada> - <year or exp YYYY-MM-DD>.pdf`, one person per resume,
 * and an `Archive` folder for anything retired.
 *
 * Pure and client-safe: every rule is in the tables below, meant to be read and edited by a person.
 */

export const DOC_TYPES = [
  "sme_list",
  "w9",
  "insurance_certificate",
  "resume",
  "bio",
  "org_chart",
  "template",
  "soc_report",
  "pci_aoc",
  "hitrust",
  "iso_certificate",
  "license",
  "policy",
  "certificate",
  "compliance_document",
  "document",
] as const;
export type DocType = (typeof DOC_TYPES)[number];

export const DOC_TYPE_LABELS: Record<DocType, string> = {
  sme_list: "Expert list",
  w9: "W-9",
  insurance_certificate: "Insurance certificate",
  resume: "Resume",
  bio: "Bio",
  org_chart: "Org chart",
  template: "Template",
  soc_report: "SOC report",
  pci_aoc: "PCI attestation (AOC)",
  hitrust: "HITRUST",
  iso_certificate: "ISO certificate",
  license: "License or bond",
  policy: "Policy or plan",
  certificate: "Certificate",
  compliance_document: "Compliance document",
  document: "Document",
};

/** First match wins, tried on the filename, then on each folder from the deepest up. */
const TYPE_RULES: Array<[DocType, RegExp]> = [
  ["sme_list", /\bsmes?\b|subject matter expert|contributor list/],
  ["w9", /\bw[\s_-]?9s?\b/],
  ["insurance_certificate", /certificates? of insurance|\bcois?\b|\bacord\b|insurance/],
  ["org_chart", /\borg(?:ani[sz]ation(?:al)?)?[\s_-]*charts?\b/],
  ["resume", /\bresum[eé]s?\b|\bcvs?\b|key personnel/],
  ["bio", /\bbios?\b|\bbiograph(?:y|ies)\b/],
  ["template", /\btemplates?\b/],
  ["soc_report", /\bsoc[\s_-]?(?:1|2|3|i{1,3})\b|\bsoc reports?\b|\bssae[\s_-]?1[68]\b/],
  ["pci_aoc", /\baoc\b|attestation of compliance|\bpci\b/],
  ["hitrust", /\bhitrust\b/],
  ["iso_certificate", /\biso[\s_-]?(?:27001|9001|27701|22301)\b/],
  ["license", /\blicen[cs]es?\b|\bbonds?\b|\bbonding\b/],
  ["policy", /\bpolic(?:y|ies)\b|\bbusiness continuity\b|\bdisaster recovery\b|\bincident response\b/],
  ["certificate", /\bcertificat(?:e|es|ion|ions)\b|\baccreditation\b/],
  ["compliance_document", /\bcompliance\b|\bit attachments?\b|\brfp attachments?\b|\bsecurity\b/],
];

export const SHELF_FOR_TYPE: Record<DocType, Shelf> = {
  sme_list: "people",
  w9: "insurance_and_tax",
  insurance_certificate: "insurance_and_tax",
  resume: "people",
  bio: "people",
  org_chart: "people",
  template: "templates",
  soc_report: "certifications",
  pci_aoc: "certifications",
  hitrust: "certifications",
  iso_certificate: "certifications",
  license: "certifications",
  policy: "certifications",
  certificate: "certifications",
  compliance_document: "certifications",
  document: "documents",
};

const TOPICS_FOR_TYPE: Record<DocType, string[]> = {
  sme_list: ["company_information"],
  w9: ["attachments_and_certifications", "finance"],
  insurance_certificate: ["attachments_and_certifications", "legal"],
  resume: ["company_information"],
  bio: ["company_information"],
  org_chart: ["company_information"],
  template: [],
  soc_report: ["attachments_and_certifications", "information_security"],
  pci_aoc: ["attachments_and_certifications", "information_security"],
  hitrust: ["attachments_and_certifications", "information_security"],
  iso_certificate: ["attachments_and_certifications", "information_security"],
  license: ["attachments_and_certifications", "compliance"],
  policy: ["attachments_and_certifications"],
  certificate: ["attachments_and_certifications"],
  compliance_document: ["attachments_and_certifications", "compliance"],
  document: [],
};

export function topicsForDocType(t: DocType): string[] {
  return TOPICS_FOR_TYPE[t];
}

export type Entity = "TSI" | "TSI Canada";

export interface DocumentFacts {
  shelf: Shelf;
  doc_type: DocType;
  entity: Entity;
  /** Anywhere under a folder named Archive. */
  archived: boolean;
  /** The filename as Joana wrote it, without the extension. */
  title: string;
  /** Latest four-digit year in the filename (2019-2039), else the year of a date in it. */
  year: number | null;
  /** From `exp 2027-03-31`, `valid through 3/31/2027`, `... to 6-1-27`: ISO date. */
  valid_through: string | null;
  /** Any other full date in the filename: ISO date. */
  dated: string | null;
  /** Resumes and bios: the person's name, when the filename carries one. */
  person: string | null;
  /** The folder the file sits in (keeps Joana's subfolders, e.g. a resume team). */
  folder: string | null;
  /** Files with the same key are versions of one document; the newest one is current. */
  family_key: string;
}

const MONTHS: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };
const DATE_SRC = String.raw`(\d{4}-\d{1,2}-\d{1,2}|\d{1,2}[./-]\d{1,2}[./-]\d{2,4}|(?:jan|feb|mar|apr|may|jun|jul|aug|sept?|oct|nov|dec)[a-z]*\.?\s+\d{1,2},?\s+\d{4})`;
const VALID_RE = new RegExp(String.raw`(?:\bexp(?:ires|iry|iration|\.)?|\bvalid(?:\s+(?:through|thru|to|until))?|\bthru|\bthrough|\buntil|\bto)\s*[:\s-]?\s*` + DATE_SRC, "i");
const DATE_RE = new RegExp(DATE_SRC, "gi");

const pad = (n: number) => String(n).padStart(2, "0");

/** `2027-3-31`, `3/31/2027`, `6-1-27`, `Mar 31, 2027` -> `2027-03-31`; null when it isn't a real date. */
export function parseLooseDate(raw: string): string | null {
  const s = raw.trim().toLowerCase().replace(/\.$/, "");
  let y: number, m: number, d: number;
  let hit = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s);
  if (hit) [y, m, d] = [Number(hit[1]), Number(hit[2]), Number(hit[3])];
  else if ((hit = /^(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})$/.exec(s))) {
    [m, d, y] = [Number(hit[1]), Number(hit[2]), Number(hit[3])];
    if (y < 100) y += 2000;
  } else if ((hit = /^([a-z]+)\.?\s+(\d{1,2}),?\s+(\d{4})$/.exec(s))) {
    const month = MONTHS[hit[1].slice(0, 4)] ?? MONTHS[hit[1].slice(0, 3)];
    if (!month) return null;
    [m, d, y] = [month, Number(hit[2]), Number(hit[3])];
  } else return null;
  if (m < 1 || m > 12 || d < 1 || d > 31 || y < 1990 || y > 2099) return null;
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCMonth() !== m - 1) return null;
  return `${y}-${pad(m)}-${pad(d)}`;
}

const lower = (s: string) => s.toLowerCase().replace(/[_]+/g, " ");

function typeFor(text: string): DocType | null {
  for (const [t, re] of TYPE_RULES) if (re.test(text)) return t;
  return null;
}

/** Words that describe the file rather than name the person in it. */
const NOT_A_NAME = /\b(resum[eé]s?|cvs?|bios?|biography|tsi|canada|updated?|new|old|format|final|draft|copy|version|v\d+|rev\d*|\d+)\b/gi;

/**
 * A name in "<type> - <vertical> - <name>" is the last part that reads as one, so "Resume - BPO - Jane Doe" names Jane
 * Doe, not "BPO Jane Doe" (D-639: the writing team's convention). A title with no " - " parts is read whole.
 */
function personFrom(title: string): string | null {
  const parts = title.split(/\s+[-–—]\s+/);
  if (parts.length > 1) for (const part of [...parts].reverse()) {
    const name = nameIn(part);
    if (name) return name;
  }
  return nameIn(title);
}

function nameIn(title: string): string | null {
  const words = title
    .replace(/\([^)]*\)/g, " ")
    .replace(NOT_A_NAME, " ")
    .split(/[\s,_-]+/)
    .filter((w) => /^[A-Za-zÀ-ÿ.'’]+$/.test(w) && w.length > 1);
  if (words.length < 2 || words.length > 4) return null;
  return words.join(" ");
}

/** Title without dates, years, versions or the entity, for grouping versions of one document. */
function familyName(title: string): string {
  return lower(title)
    .replace(VALID_RE, " ")
    .replace(DATE_RE, " ")
    .replace(/\b(19|20)\d{2}\b/g, " ")
    .replace(/\b(tsi canada|tsi|canada|final|draft|copy|updated?|new|old|current|signed|unprotected|v\d+|rev\d*|version \d+)\b/g, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** `relPath` is relative to the synced SharePoint folder, with either slash. */
export function classifyDocument(relPath: string): DocumentFacts {
  const parts = relPath.split(/[\\/]+/).filter(Boolean);
  const file = parts.pop() ?? relPath;
  const title = file.replace(/\.[^./]+$/, "").replace(/_+/g, " ").replace(/\s+/g, " ").trim() || file;
  const folders = parts;
  const name = lower(title);
  const whole = lower([...folders, title].join(" / "));

  let doc_type = typeFor(name);
  if (!doc_type) for (const f of [...folders].reverse()) if ((doc_type = typeFor(lower(f)))) break;
  doc_type ??= "document";

  const archived = folders.some((f) => /\barchived?\b|\barchives\b/i.test(f));
  const entity: Entity = /\btsi[\s_-]*canada\b|\bcanad(?:a|ian)\b|\bcdn\b/.test(whole) ? "TSI Canada" : "TSI";

  const validHit = VALID_RE.exec(title);
  const valid_through = validHit ? parseLooseDate(validHit[1]) : null;
  const rest = validHit ? title.replace(validHit[0], " ") : title;
  const dated = [...rest.matchAll(DATE_RE)].map((m) => parseLooseDate(m[1])).find(Boolean) ?? null;
  const years = [...title.matchAll(/(?<!\d)(20[0-3]\d)(?!\d)/g)].map((m) => Number(m[1]));
  const fromDates = [valid_through, dated].filter(Boolean).map((d) => Number(d!.slice(0, 4)));
  const year = years.length ? Math.max(...years) : fromDates.length ? Math.min(...fromDates) : null;

  return {
    shelf: SHELF_FOR_TYPE[doc_type],
    doc_type,
    entity,
    archived,
    title,
    year,
    valid_through,
    dated,
    person: doc_type === "resume" || doc_type === "bio" ? personFrom(title) : null,
    folder: folders.length ? folders[folders.length - 1] : null,
    family_key: `${doc_type}|${entity}|${familyName(title)}`,
  };
}

/** The date a newer version is judged by: valid-through, else the date, else the year. */
export function versionDate(f: Pick<DocumentFacts, "valid_through" | "dated" | "year">): string {
  return f.valid_through ?? f.dated ?? (f.year ? `${f.year}-01-01` : "");
}

/** `.pdf` from `a/b/Report.PDF`; empty for no extension or a dotfile. Client-safe (no node:path). */
export function extensionOf(file: string): string {
  const base = file.split(/[\\/]/).pop() ?? file;
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(dot).toLowerCase() : "";
}
