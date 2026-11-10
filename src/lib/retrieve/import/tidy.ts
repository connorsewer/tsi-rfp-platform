import type { LineOfBusiness } from "@/lib/domain/enums";

/**
 * D-045. Rule-based clean-up of a Responsive entry before it reaches the library. No model
 * calls. The team writes a label in front of many questions ("Healthcare - …", "GENERAL - …",
 * "HR TSI CANADA - …"), spells the client merge field a dozen ways, and leaves blanks like
 * "XXX years" or "[INSERT NAME]". This moves the label into `labels`, keeps the original
 * wording as an alternate question, writes the merge field one way and lists the blanks.
 * Only labels in the tables below are taken off a title, so a question that merely starts
 * with a short phrase and a dash keeps its words.
 */

export interface TitleLabels {
  /** The market the question was written for: Healthcare, Government, Higher Education… */
  market?: string;
  /** The line of business or entity the label names. */
  line?: LineOfBusiness;
  /** A section of the RFP the answer belongs to: Reporting, HR, Pricing… */
  section?: string;
}

const MARKETS: Record<string, string> = {
  healthcare: "Healthcare",
  government: "Government",
  "higher education": "Higher Education",
  education: "Education",
  "financial services": "Financial Services",
  "financial service": "Financial Services",
  "energy & utilities": "Energy & Utilities",
  commercial: "Commercial",
  tolling: "Tolling",
};

const LINES: Record<string, LineOfBusiness> = {
  arm: "ARM",
  debtnext: "DEBTNEXT",
  "tsi canada": "TSI_CANADA",
  cxbpo: "CXBPO",
  uas: "LOAN_SERVICING",
  vetvantage: "VETVANTAGE",
  "healthcare rcm": "HCRCM",
  "call center": "CXBPO",
  bpo: "CXBPO",
};

const SECTIONS: Record<string, string> = {
  reporting: "Reporting",
  "reporting and analytics": "Reporting",
  "quality assurance": "Quality assurance",
  implementation: "Implementation",
  pricing: "Pricing",
  "client services": "Client services",
  hr: "HR",
  diversity: "Diversity",
  "attorney network": "Attorney network",
  "agency management process": "Agency management",
  "debt sales process": "Debt sales",
  "debt sale process": "Debt sales",
  training: "Training",
  "media provision": "Media provision",
  "technology utilization": "Technology",
  "process improvement strategies": "Process improvement",
  "agent efficiency tools": "Agent tools",
  "scalability and flexibility": "Scalability",
};

/** "General" says nothing about the answer, so it goes and leaves no label. */
const NO_LABEL = new Set(["general"]);

const key = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");

/** One label part, or null when the words aren't a label we know. */
function part(raw: string, into: TitleLabels): boolean {
  const k = key(raw);
  if (NO_LABEL.has(k)) return true;
  if (MARKETS[k] && !into.market) return ((into.market = MARKETS[k]), true);
  if (LINES[k] && !into.line) return ((into.line = LINES[k]), true);
  if (SECTIONS[k] && !into.section) return ((into.section = SECTIONS[k]), true);
  return false;
}

/** "HR Healthcare RCM", "Energy & Utilities (DebtNext)", "b. Government", "TSI CANADA". */
export function parseLabel(raw: string): TitleLabels | null {
  const out: TitleLabels = {};
  const s = raw.replace(/^(?:[a-z]|\d{1,2})\.\s+/i, "").trim();
  const paren = /^(.+?)\s*\(([^)]+)\)$/.exec(s);
  if (paren) return part(paren[1], out) && part(paren[2], out) ? out : null;
  if (part(s, out)) return out;
  const hr = /^hr\s+(.+)$/i.exec(s);
  if (hr && part("hr", out) && part(hr[1], out)) return out;
  return null;
}

/** Collapse runs of spaces and the stray " : " left where a question ran into its follow-up. */
function tidySpaces(s: string): string {
  return s
    .replace(/[ \t ]{2,}/g, " ")
    .replace(/\?\s+:\s+/g, "? ")
    .trim();
}

/** A question with a known label in front, split. Anything else comes back as it was. */
export function splitTitleLabel(question: string): {
  title: string;
  labels: TitleLabels | null;
} {
  const q = tidySpaces(question);
  const m = /^([^\n]{2,50}?)\s+[-–]\s+(\S[\s\S]*)$/.exec(q);
  if (!m) return { title: q, labels: null };
  const labels = parseLabel(m[1]);
  if (!labels) return { title: q, labels: null };
  const rest = m[2].trim();
  return { title: rest.charAt(0).toUpperCase() + rest.slice(1), labels };
}

/** The one spelling of the client merge field. It is also the most common one in the export. */
export const CLIENT_FIELD = "[ClientName]";
const CLIENT_VARIANTS = /\[\s*c+l+i+e+n+t\s*n[a-z]{2,3}\s*\]/gi;

export function normalizeClientField(text: string): {
  text: string;
  changed: number;
} {
  let changed = 0;
  const out = text.replace(CLIENT_VARIANTS, (m) => {
    if (m !== CLIENT_FIELD) changed++;
    return CLIENT_FIELD;
  });
  return { text: out, changed };
}

/** The client's name in place of the merge field, however it is spelled. A draft is written for one client. */
export function fillClientField(text: string, client: string): string {
  const name = client.trim();
  return name ? text.replace(CLIENT_VARIANTS, () => name) : text;
}

/** Blanks someone meant to fill before sending: "[INSERT NAME]", "XXX years", "[page XX]", and a best guess's "[To confirm: …]" (D-423). */
const BLANKS = /\[(?:insert|describe|provide|give|to confirm|name of|client address|rfp (?:title|name)|page x+|exhibit x+)[^\]\n]*\]|\bX{3,}\b/gi;

export function blanksIn(text: string): string[] {
  return [...new Set(text.match(BLANKS) ?? [])];
}

/** What must not reach a buyer: a blank, or a client merge field nobody filled. */
export function leftoversIn(text: string): string[] {
  return [...new Set([...(text.match(CLIENT_VARIANTS) ?? []), ...blanksIn(text)])];
}

/** Responsive tags answers with the bid they were written for: "Source: CarMax". */
export function writtenFor(tags: string): string[] {
  const out: string[] = [];
  for (const line of tags.split(/\n/)) {
    const m = /^\s*source\s*:\s*(.+?)\s*$/i.exec(line);
    if (m && !out.includes(m[1])) out.push(m[1]);
  }
  return out;
}

export interface TidyInput {
  question: string;
  answer: string;
  tags: string;
  alternates: string;
  /** Responsive's "Alert Text", a note to whoever reuses the answer. */
  alert: string;
}

export interface Tidied {
  title: string;
  body: string;
  /** The alternates, with the original question added when the title changed. */
  alternates: string;
  metadata: {
    labels?: TitleLabels;
    written_for?: string[];
    blanks?: string[];
    alert?: string;
  };
  usage_conditions: string | null;
  changes: { label: boolean; client_field: number; spaces: boolean };
}

export function tidyEntry(e: TidyInput): Tidied {
  const { title: split, labels } = splitTitleLabel(e.question);
  const t = normalizeClientField(split);
  const b = normalizeClientField(e.answer);
  const original = e.question.trim();
  const alternates =
    t.text !== original && !e.alternates.split(/\n/).some((a) => a.trim() === original) ? [e.alternates.trim(), original].filter(Boolean).join("\n") : e.alternates;
  const blanks = blanksIn(`${t.text}\n${b.text}`);
  const sources = writtenFor(e.tags);
  const alert = e.alert.trim();
  return {
    title: t.text,
    body: b.text,
    alternates,
    metadata: {
      ...(labels ? { labels } : {}),
      ...(sources.length ? { written_for: sources } : {}),
      ...(blanks.length ? { blanks } : {}),
      ...(alert ? { alert } : {}),
    },
    usage_conditions: alert || null,
    changes: {
      label: !!labels,
      client_field: t.changed + b.changed,
      spaces: tidySpaces(e.question) !== original,
    },
  };
}
