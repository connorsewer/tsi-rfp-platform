import { createHash, randomUUID } from "node:crypto";
import type { Db } from "@/lib/domain/db";
import { LINE_OF_BUSINESS, type LineOfBusiness } from "@/lib/domain/enums";
import { domain_owners, facts_registry, people, workflow_events } from "@/lib/domain/schema";
import { ensureFts, indexContentItem, rawClient, tagText } from "../fts";
import { APPROVED_TRUST, demoteToReview } from "../trust";
import { parseLibraryDoc } from "./library-doc";
import { readResponsive } from "./responsive";
import { readKbWiki } from "./kb-wiki";
import { readFactsRegistry } from "./facts-registry";
import { readSmeList } from "./sme-list";

/**
 * Content import (WO-retrieve item 6). Merges the four content sources into
 * `content_items`, loads the facts registry, and loads the SME list into
 * `people` / `domain_owners`.
 *
 * Everything imported is `imported_unreviewed` (BR-012) — nothing here may ever
 * produce `approved_trusted`. Promotion is a human act recorded in
 * `verification_ledger`.
 *
 * Merge rule: one row per Responsive `ID`. Library-doc entries carry the same
 * ID (recon §5: 20/20 matched) and enrich that row; they only replace the
 * answer text when the Responsive answer is empty. Idempotent: rows are
 * upserted on (origin, origin_ref), so a rerun updates in place.
 *
 * Streaming: the library DOCX and the three .xlsx files are read as streams and
 * written row by row, so peak memory is one entry, not one corpus.
 */

export const DEMO_DATA_ROOT =
  "/Users/connorlaughlin/Documents/Claude Cowork/TSI Marketing/projects/2026-06_rfp-tool/source/nikki-provided/2026-09-22_onedrive/00 - 2026 RFPs";
const KNOWLEDGE_ROOT = "/Users/connorlaughlin/Documents/Claude Cowork/TSI Marketing/knowledge";

export const DEFAULT_PATHS = {
  libraryDoc: `${DEMO_DATA_ROOT}/Library Content Used 3X times used after 7-1-25.docx`,
  responsive: [
    `${KNOWLEDGE_ROOT}/kb/data/raw/responsive_entries_2026-06-17/Responsive entries - 1 of 3 (6.17.26).xlsx`,
    `${KNOWLEDGE_ROOT}/kb/data/raw/responsive_entries_2026-06-17/Responsive entries - 2 of 3 (6.17.26).xlsx`,
    `${KNOWLEDGE_ROOT}/kb/data/raw/responsive_entries_2026-06-17/Responsive entries - 3 of 3 (6.17.26).xlsx`,
  ],
  kbWiki: `${KNOWLEDGE_ROOT}/kb/wiki/current`,
  factsRegistry: `${KNOWLEDGE_ROOT}/kb/wiki/current/00-corpus-governance/00-1-canonical-facts-registry.md`,
  smeList: `${DEMO_DATA_ROOT}/TSI RFP SME and Contributor List v3.xlsx`,
} as const;

// ------------------------------------------------------------- taxonomy

/**
 * Responsive/library `Collections` value -> line of business. Unknown collections
 * fall through to OTHER. A cell may hold several collections on separate lines.
 */
export const COLLECTION_TO_LOB: Record<string, LineOfBusiness> = {
  "tsi arm": "ARM",
  "tsi arm - third-party": "ARM",
  "tsi arm - first party": "ARM",
  "arm/call center": "ARM",
  "tsi call center": "CXBPO",
  "healthcare rcm ebo": "HCRCM",
  "debtnext": "DEBTNEXT",
  "uas": "LOAN_SERVICING",
  "vetvantage": "VETVANTAGE",
  "tsi canada": "TSI_CANADA",
  "tsi company info": "OTHER",
  "information security": "OTHER",
  "compliance": "OTHER",
  "biographies & resumes": "OTHER",
  "references": "OTHER",
  "training": "OTHER",
};

/** KB front-matter `lob` -> line of business. Cross-LOB fans out to every value. */
const KB_LOB: Record<string, LineOfBusiness[]> = {
  "cross-lob": [...LINE_OF_BUSINESS],
  corporate: ["OTHER"],
  arm: ["ARM"],
  "healthcare-rcm": ["HCRCM"],
  "cx-bpo": ["CXBPO"],
  debtnext: ["DEBTNEXT"],
  "loan-servicing": ["LOAN_SERVICING"],
};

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

/** Collections that also name a content domain outright. */
const COLLECTION_TO_DOMAIN: Record<string, string> = {
  "information security": "information_security",
  compliance: "compliance",
  references: "references",
  training: "training",
  "biographies & resumes": "company_information",
};

const splitCollections = (raw: string) =>
  raw
    .split(/[\n;]+/)
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);

export function lobTagsFor(collections: string, tags: string): LineOfBusiness[] {
  const out = new Set<LineOfBusiness>();
  for (const c of splitCollections(collections)) out.add(COLLECTION_TO_LOB[c] ?? "OTHER");
  const text = tags.toLowerCase();
  if (/\bvetvantage\b/.test(text)) out.add("VETVANTAGE");
  if (/\bcanada\b/.test(text)) out.add("TSI_CANADA");
  if (/\bdebtnext\b|\bdplat\b/.test(text)) out.add("DEBTNEXT");
  if (/\bhealthcare\b|\brcm\b|\bpulse\b/.test(text)) out.add("HCRCM");
  if (/\buas\b|\bloan servicing\b/.test(text)) out.add("LOAN_SERVICING");
  if (out.size === 0) out.add("OTHER");
  return [...out];
}

export function domainTagsFor(...texts: string[]): string[] {
  const text = texts.join(" ").toLowerCase();
  const out = new Set<string>();
  for (const c of splitCollections(texts[0] ?? "")) {
    const domain = COLLECTION_TO_DOMAIN[c];
    if (domain) out.add(domain);
  }
  for (const [domain, words] of Object.entries(CONTENT_DOMAIN_KEYWORDS)) {
    if (words.some((w) => text.includes(w))) out.add(domain);
  }
  return [...out];
}

// --------------------------------------------------------------- upsert

export function contentHash(title: string, body: string): string {
  return createHash("sha256").update(`${title}\n${body}`, "utf8").digest("hex");
}

interface ContentRow {
  title: string;
  content_type: string;
  body: string;
  trust_status: string;
  line_of_business_tags: string[];
  domain_tags: string[];
  origin: string;
  origin_ref: string;
  usage_count: number | null;
  last_used_at: string | null;
  last_reviewed_at: string | null;
  next_review_due_at: string | null;
  metadata: Record<string, unknown>;
  /** Extra text for the FTS `tags` column (source tag strings, keywords). */
  tag_text: string;
}

/** Prepared statements, built once per import. */
function statements(db: Db) {
  const client = rawClient(db);
  return {
    findAnswer: client.prepare(
      `SELECT content_item_id, title, content_text_or_reference AS body, metadata, usage_count
         FROM content_items WHERE origin_ref = ? AND origin IN ('responsive_export', 'library_doc')`,
    ),
    findByOrigin: client.prepare(
      `SELECT content_item_id FROM content_items WHERE origin = ? AND origin_ref = ?`,
    ),
    current: client.prepare(`SELECT content_hash, trust_status FROM content_items WHERE content_item_id = ?`),
    insert: client.prepare(
      `INSERT INTO content_items (content_item_id, title, content_type, content_text_or_reference, content_hash,
         trust_status, line_of_business_tags, domain_tags, origin, origin_ref, usage_count, last_used_at,
         last_reviewed_at, next_review_due_at, metadata, version, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
    ),
    update: client.prepare(
      `UPDATE content_items SET title = ?, content_type = ?, content_text_or_reference = ?, content_hash = ?,
         line_of_business_tags = ?, domain_tags = ?, origin = ?, usage_count = ?,
         last_used_at = ?, last_reviewed_at = ?, next_review_due_at = ?, metadata = ?, version = version + ?
       WHERE content_item_id = ?`,
    ),
  };
}
type Statements = ReturnType<typeof statements>;

function writeRow(db: Db, st: Statements, row: ContentRow, existingId: string | null, correlation_id: string): string {
  const id = existingId ?? randomUUID();
  const hash = contentHash(row.title, row.body);
  const args = [
    row.title,
    row.content_type,
    row.body,
    hash,
    row.trust_status,
    JSON.stringify(row.line_of_business_tags),
    JSON.stringify(row.domain_tags),
    row.origin,
    row.usage_count,
    row.last_used_at,
    row.last_reviewed_at,
    row.next_review_due_at,
    JSON.stringify(row.metadata),
  ];
  // trust_status (args[4]) is set on insert only; a rerun must never undo a human promotion (H2).
  // Unchanged text keeps its version; the tags, usage and review dates still refresh (A8).
  if (existingId) {
    const current = st.current.get(id) as { content_hash: string; trust_status: string };
    const changed = current.content_hash !== hash;
    st.update.run(...args.slice(0, 4), ...args.slice(5), changed ? 1 : 0, id);
    // New text under an approved status would vouch for words nobody reviewed.
    if (changed && (APPROVED_TRUST as readonly string[]).includes(current.trust_status)) {
      demoteToReview(db, { content_item_id: id, actor_id: "retrieve.import", note: `The ${row.origin} text changed on re-import.`, correlation_id });
    }
  } else st.insert.run(id, ...args.slice(0, 8), row.origin_ref, ...args.slice(8), new Date().toISOString());
  indexContentItem(db, {
    content_item_id: id,
    title: row.title,
    body: row.body,
    tags: tagText(row.tag_text, row.line_of_business_tags, row.domain_tags),
  });
  return id;
}

// ------------------------------------------------------------- importAll

export interface ImportCounts {
  responsive_rows: number;
  responsive_empty_answers: number;
  library_entries: number;
  /** Library entries with no Responsive row: these get `origin = library_doc`. */
  library_only: number;
  /** Library entries that enriched an existing Responsive row. */
  library_enriched: number;
  /** Library answers that replaced an empty Responsive answer. */
  library_answer_wins: number;
  library_non_active: number;
  kb_articles: number;
  facts_rows: number;
  people: number;
  domain_owners: number;
  by_origin: Record<string, number>;
  by_trust_status: Record<string, number>;
}

export interface ImportOptions {
  libraryDoc?: string;
  responsive?: readonly string[];
  kbWiki?: string;
  factsRegistry?: string;
  smeList?: string;
  correlation_id?: string;
  /** Called every `progressEvery` rows and at each stage boundary. */
  onProgress?: (message: string) => void;
  progressEvery?: number;
}

export async function importAll(db: Db, opts: ImportOptions = {}): Promise<ImportCounts> {
  const paths = { ...DEFAULT_PATHS, ...opts };
  const every = opts.progressEvery ?? 500;
  const say = (m: string) => opts.onProgress?.(m);
  ensureFts(db);
  const st = statements(db);
  const correlation_id = opts.correlation_id ?? randomUUID();
  const counts: ImportCounts = {
    responsive_rows: 0,
    responsive_empty_answers: 0,
    library_entries: 0,
    library_only: 0,
    library_enriched: 0,
    library_answer_wins: 0,
    library_non_active: 0,
    kb_articles: 0,
    facts_rows: 0,
    people: 0,
    domain_owners: 0,
    by_origin: {},
    by_trust_status: {},
  };

  // 1. Responsive export: the spine. One row per ID.
  say("responsive: streaming three .xlsx files");
  for await (const rec of readResponsive([...paths.responsive])) {
    counts.responsive_rows++;
    if (!rec.answer) counts.responsive_empty_answers++;
    const existing = st.findAnswer.get(rec.id) as { content_item_id: string; body: string } | undefined;
    writeRow(
      db,
      st,
      {
        title: rec.question,
        content_type: "atomic_answer",
        // An empty Responsive answer keeps the library answer that filled it last run.
        body: rec.answer || (existing?.body ?? ""),
        trust_status: "imported_unreviewed",
        line_of_business_tags: lobTagsFor("", rec.tags),
        domain_tags: domainTagsFor("", rec.tags, rec.question),
        origin: "responsive_export",
        origin_ref: rec.id,
        usage_count: rec.used_count,
        last_used_at: rec.last_used_date,
        last_reviewed_at: null,
        next_review_due_at: null,
        metadata: {
          tags: rec.tags,
          alternate_questions: rec.alternate_questions,
          created_date: rec.created_date,
        },
        tag_text: `${rec.tags} ${rec.alternate_questions}`,
      },
      existing?.content_item_id ?? null,
      correlation_id,
    );
    if (counts.responsive_rows % every === 0) say(`responsive: ${counts.responsive_rows} rows`);
  }

  // 2. Library doc: enriches the same IDs with Collections, Star Rating, Status, review dates.
  say("library doc: streaming word/document.xml");
  for await (const rec of parseLibraryDoc(paths.libraryDoc)) {
    counts.library_entries++;
    if (!rec.question_id) { say(`library doc: entry without Question Id skipped: ${rec.question.slice(0, 80)}`); continue; }
    const m = rec.metadata;
    const status = (m["Status"] ?? "").trim().toUpperCase();
    if (status && status !== "ACTIVE") counts.library_non_active++;
    const existing = st.findAnswer.get(rec.question_id) as
      | { content_item_id: string; title: string; body: string; metadata: string; usage_count: number | null }
      | undefined;
    const previousMeta: Record<string, unknown> = existing ? (JSON.parse(existing.metadata) as Record<string, unknown>) : {};
    let body = existing?.body ?? "";
    if (!body.trim() && rec.answer) {
      body = rec.answer;
      if (existing) counts.library_answer_wins++;
    }
    if (existing) counts.library_enriched++;
    else counts.library_only++;
    const parsedUsed = m["Used Count"] ? Number(m["Used Count"].replace(/,/g, "")) : NaN;
    const usedCount = Number.isFinite(parsedUsed) ? parsedUsed : (existing?.usage_count ?? null);
    const tags = m["Tags"] ?? "";
    const collections = m["Collections"] ?? "";
    writeRow(
      db,
      st,
      {
        title: existing?.title || rec.question,
        content_type: "atomic_answer",
        body: body || rec.answer,
        trust_status: status && status !== "ACTIVE" ? "archived" : "imported_unreviewed",
        line_of_business_tags: lobTagsFor(collections, tags),
        domain_tags: domainTagsFor(collections, tags, rec.question),
        origin: existing ? "responsive_export" : "library_doc",
        origin_ref: rec.question_id,
        usage_count: Number.isFinite(usedCount) ? usedCount : null,
        last_used_at: m["Last Used Date"] || null,
        last_reviewed_at: m["Last Reviewed Date"] || null,
        next_review_due_at: m["Next Review Date"] || null,
        metadata: {
          ...previousMeta,
          collections,
          star_rating: m["Star Rating"] ?? null,
          status: m["Status"] ?? null,
          library_tags: tags,
          project_name: m["Project Name"] ?? null,
          section_name: m["Section Name"] ?? null,
          alternate_questions: m["Alternate Questions"] || previousMeta.alternate_questions || "",
        },
        tag_text: `${tags} ${collections} ${m["Alternate Questions"] ?? ""}`,
      },
      existing?.content_item_id ?? null,
      correlation_id,
    );
    if (counts.library_entries % every === 0) say(`library doc: ${counts.library_entries} entries`);
  }

  // 3. KB wiki articles.
  say("kb wiki: reading articles");
  for (const article of readKbWiki(paths.kbWiki)) {
    counts.kb_articles++;
    const fm = article.front_matter;
    const str = (k: string) => (typeof fm[k] === "string" ? (fm[k] as string) : "");
    const arr = (k: string) => (Array.isArray(fm[k]) ? (fm[k] as string[]) : []);
    const existing = st.findByOrigin.get("kb_wiki", article.article_id) as { content_item_id: string } | undefined;
    writeRow(
      db,
      st,
      {
        title: article.title,
        content_type: kbContentType(str("article_type")),
        body: article.body,
        trust_status: kbTrustStatus(str("governance"), str("proof_status")),
        line_of_business_tags: KB_LOB[str("lob").toLowerCase()] ?? ["OTHER"],
        domain_tags: domainTagsFor("", arr("keywords").join(" "), `${str("domain")} ${article.title}`),
        origin: "kb_wiki",
        origin_ref: article.article_id,
        usage_count: null,
        last_used_at: null,
        last_reviewed_at: str("last_verified") || null,
        next_review_due_at: null,
        metadata: { ...fm, file: article.file },
        tag_text: [...arr("keywords"), str("domain"), str("article_type")].join(" "),
      },
      existing?.content_item_id ?? null,
      correlation_id,
    );
  }

  // 4. Facts registry plus the demo overlay.
  say("facts registry");
  const facts = readFactsRegistry(paths.factsRegistry);
  for (const fact of facts) {
    db.insert(facts_registry).values(fact).onConflictDoUpdate({ target: facts_registry.fact_id, set: fact }).run();
  }
  counts.facts_rows = facts.length;

  // 5. SME list -> people and domain_owners.
  say("sme list");
  const smes = await readSmeList(paths.smeList);
  const primaryTaken = new Set<string>();
  for (const sme of smes) {
    const existing = db.select().from(people).all().find((p) => p.name === sme.name && p.email === sme.email);
    const person_id =
      existing?.person_id ??
      db
        .insert(people)
        .values({
          name: sme.name,
          email: sme.email,
          department: sme.department,
          title: sme.title,
          rfp_responsibility: sme.rfp_responsibility,
        })
        .returning()
        .get().person_id;
    for (const domain of sme.domains) {
      const role_type = primaryTaken.has(domain) ? "contributor" : "primary";
      primaryTaken.add(domain);
      const already = db
        .select()
        .from(domain_owners)
        .all()
        .some((d) => d.person_id === person_id && d.domain === domain);
      if (already) continue;
      db.insert(domain_owners).values({ person_id, domain, role_type }).run();
    }
  }

  // Tallies straight from the tables, so a rerun reports the real state.
  const client = rawClient(db);
  counts.people = (client.prepare(`SELECT COUNT(*) AS n FROM people`).get() as { n: number }).n;
  counts.domain_owners = (client.prepare(`SELECT COUNT(*) AS n FROM domain_owners`).get() as { n: number }).n;
  for (const row of client.prepare(`SELECT origin, COUNT(*) AS n FROM content_items GROUP BY origin`).all() as Array<{ origin: string; n: number }>) {
    counts.by_origin[row.origin] = row.n;
  }
  for (const row of client.prepare(`SELECT trust_status, COUNT(*) AS n FROM content_items GROUP BY trust_status`).all() as Array<{ trust_status: string; n: number }>) {
    counts.by_trust_status[row.trust_status] = row.n;
  }

  db.insert(workflow_events)
    .values({
      correlation_id,
      event_type: "content.import_completed",
      actor_type: "system",
      actor_id: "retrieve.importAll",
      metadata: counts as unknown as Record<string, unknown>,
    })
    .run();
  say("import complete");
  return counts;
}

/** KB `article_type` -> `CONTENT_TYPE`. */
export function kbContentType(articleType: string): string {
  if (articleType === "proof") return "fact";
  if (articleType === "regulatory") return "policy_or_control";
  return "narrative";
}

/**
 * KB `governance` + `proof_status` -> `TRUST_STATUS`. An importer never grants any approved
 * status (BR-012, always-human list): `external-safe` + `verified` still lands as review_needed;
 * the governance signal stays in `metadata` for the human who promotes it via promoteContentItem.
 */
export function kbTrustStatus(governance: string, proofStatus: string): string {
  if (governance === "external-safe" && proofStatus === "verified") return "review_needed";
  if (governance === "needs-verification") return "review_needed";
  if (governance === "internal-only") return "reference_only";
  return "imported_unreviewed";
}
