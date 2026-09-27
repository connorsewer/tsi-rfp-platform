/**
 * The content taxonomy's keyword table: text (tags, collections, a requirement's category
 * or wording) -> content domains, the same domains `domain_owners` rows name. Import tags
 * library items with it; Write uses it to route a question to its domain's owner.
 * No db and no fs here.
 */

/** Tag / collection keywords -> content taxonomy domain. Read and edit this table by hand. */
export const CONTENT_DOMAIN_KEYWORDS: Record<string, string[]> = {
  information_security: [
    "security", "encryption", "pci", "soc 2", "soc2", "iso 27001", "nist", "hitrust", "fisma", "mfa",
    "multi-factor", "multifactor", "authentication", "authorization", "rbac", "access control", "penetration",
    "vulnerability", "firewall", "breach", "disaster recovery", "business continuity", "infosec",
  ],
  compliance: ["compliance", "fdcpa", "reg f", "regulation f", "tcpa", "hipaa", "cfpb", "complaint", "audit", "regulatory", "consumer protection"],
  legal: ["legal", "litigation", "bankruptcy", "contract", "terms and conditions", "insurance", "bonding", "attorney", "indemnif", "subpoena", "garnishment"],
  finance: ["financial", "trust account", "lockbox", "remittance", "banking", "tax", "dun & bradstreet", "revenue"],
  pricing: ["pricing", "fee", "rate", "commission", "cost proposal"],
  human_resources: ["staffing", "hiring", "recruit", "employee", "background check", "eeo", "headcount", "turnover", "benefits", "job description"],
  implementation: ["implementation", "transition", "onboarding", "project plan", "kick-off", "kickoff", "integration", "api", "data transfer", "conversion", "migration"],
  reporting_and_analytics: ["reporting", "report", "analytics", "scorecard", "dashboard", "kpi", "metrics", "scoring", "statistics"],
  service_and_solution: [
    "collection", "call center", "skip trac", "letter", "dialer", "payment", "portal", "workflow", "ivr",
    "quality assurance", "crm", "facs", "omnichannel", "self-service", "first party", "third-party", "customer service",
  ],
  company_information: ["company", "headquarters", "location", "facility", "office", "history", "ownership", "organization chart", "biograph", "resume", "executive"],
  references: ["reference", "past performance", "client list", "case study", "testimonial"],
  attachments_and_certifications: ["certification", "certificate", "license", "w-9", "coi", "attachment", "exhibit", "accreditation", "corporate cert"],
  training: ["training", "curriculum", "coaching", "onboarding training"],
};

/** One line per domain for a judge option: its name, then the first few keywords. */
export const domainDescription = (domain: string) => `${domain.replace(/_/g, " ")}: ${(CONTENT_DOMAIN_KEYWORDS[domain] ?? []).slice(0, 6).join(", ")}`;

/** Collections that also name a content domain outright. */
const COLLECTION_TO_DOMAIN: Record<string, string> = {
  "information security": "information_security",
  compliance: "compliance",
  references: "references",
  training: "training",
  "biographies & resumes": "company_information",
};

export const splitCollections = (raw: string) =>
  raw
    .split(/[\n;]+/)
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);

const escape = (w: string) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Jev audit step 5. A keyword matches at the start of a word, never inside one: "rate" no longer
 * tags "accurate" as pricing, nor "api" "capital", nor "tax" "syntax". A short keyword (four
 * letters or fewer) must be the whole word, plural allowed, so "fee" doesn't tag "feedback";
 * a longer one still matches its forms ("recruit" in "recruiting", "indemnif" in "indemnify").
 */
const KEYWORD_RE: Array<[string, RegExp]> = Object.entries(CONTENT_DOMAIN_KEYWORDS).map(([domain, words]) => [
  domain,
  new RegExp(words.map((w) => (w.replace(/[^a-z0-9]/g, "").length <= 4 ? `\\b${escape(w)}(?:e?s)?\\b` : `\\b${escape(w)}`)).join("|"), "i"),
]);

export function domainTagsFor(...texts: string[]): string[] {
  const text = texts.join(" ").toLowerCase();
  const out = new Set<string>();
  for (const c of splitCollections(texts[0] ?? "")) {
    const domain = COLLECTION_TO_DOMAIN[c];
    if (domain) out.add(domain);
  }
  for (const [domain, re] of KEYWORD_RE) {
    if (re.test(text)) out.add(domain);
  }
  return [...out];
}
