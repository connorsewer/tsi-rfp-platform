import { randomUUID } from "node:crypto";
import { contentHash } from "@/lib/text/hash";
import type { Db } from "@/lib/domain/db";
import { LINE_OF_BUSINESS, type LineOfBusiness } from "@/lib/domain/enums";
import { and, eq, isNull } from "drizzle-orm";
import { domain_owners, facts_registry, people } from "@/lib/domain/schema";
import { deletedFactIds } from "@/lib/facts/delete";
import { ensureFts, indexContentItem, metadataTagText, rawClient, tagText } from "../fts";
import { APPROVED_TRUST, demoteToReview } from "../trust";
import { existsSync } from "node:fs";
import path from "node:path";
import { parseLibraryDoc } from "./library-doc";
import { attachedFilesOf, dateOf, isOlderReferenceFile, readResponsiveDocs, responsiveDocFiles, retireMissing, segmentWords, statusOf, usedCountOf } from "./responsive-docs";
import { readResponsive } from "./responsive";
import { readKbWiki } from "./kb-wiki";
import { readFactsRegistry, type FactRow } from "./facts-registry";
import { readSmeRoster, type SmeRoster } from "./sme-list";
import { tidyEntry } from "./tidy";
import { imageTargets, storeAnswerImages } from "./answer-images";
import { refineLibrary } from "../refine";
import { domainTagsFor, splitCollections } from "../domains";
import { fanOutFactChanges, refreshAnswerLinks } from "@/lib/library/fact-links";
import { keptFactFields } from "@/lib/facts/details";
import { reapplyLibraryDeletes } from "@/lib/library/delete";
import { libraryHealth, type LibraryHealth } from "../health";
import { recordEvent } from "@/lib/domain/events";
import { recheckDueIso } from "@/lib/library/recheck-day";
import { sameEmail } from "@/lib/people/email";
import { areaKey } from "@/lib/people/directory";

export { CONTENT_DOMAIN_KEYWORDS, domainTagsFor } from "../domains";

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

/**
 * Where the source files live. They default to Connor's Mac; `RFX_DATA_ROOT` and
 * `RFX_KNOWLEDGE_ROOT` point any other machine (the Railway volume, a teammate's laptop) at its
 * own copy of the same folders. Single documents also go in through Library › Add
 * document (D-097).
 */
const DEMO_DATA_ROOT =
  process.env.RFX_DATA_ROOT ||
  "/Users/connorlaughlin/Documents/Claude Cowork/TSI Marketing/projects/2026-06_rfp-tool/source/nikki-provided/2026-09-22_onedrive/00 - 2026 RFPs";
const KNOWLEDGE_ROOT = process.env.RFX_KNOWLEDGE_ROOT || "/Users/connorlaughlin/Documents/Claude Cowork/TSI Marketing/knowledge";

const DEFAULT_PATHS = {
  libraryDoc: `${DEMO_DATA_ROOT}/Library Content Used 3X times used after 7-1-25.docx`,
  responsive: [
    `${KNOWLEDGE_ROOT}/kb/data/raw/responsive_entries_2026-06-17/Responsive entries - 1 of 3 (6.17.26).xlsx`,
    `${KNOWLEDGE_ROOT}/kb/data/raw/responsive_entries_2026-06-17/Responsive entries - 2 of 3 (6.17.26).xlsx`,
    `${KNOWLEDGE_ROOT}/kb/data/raw/responsive_entries_2026-06-17/Responsive entries - 3 of 3 (6.17.26).xlsx`,
  ],
  kbWiki: `${KNOWLEDGE_ROOT}/kb/wiki/current`,
  factsRegistry: `${KNOWLEDGE_ROOT}/kb/wiki/current/00-corpus-governance/00-1-canonical-facts-registry.md`,
  smeList: `${DEMO_DATA_ROOT}/TSI RFP SME and Contributor List v3.xlsx`,
  /** D-039: Neil's full Responsive export as Word files (a folder or files). Replaces the .xlsx files when present. */
  responsiveDocs: [`${KNOWLEDGE_ROOT}/kb/data/raw/responsive_export_2026-09-23`] as readonly string[],
} as const;

/**
 * Responsive/library `Collections` value -> line of business. Unknown collections
 * fall through to OTHER. A cell may hold several collections on separate lines.
 */
const COLLECTION_TO_LOB: Record<string, LineOfBusiness> = {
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

/** D-045: the line a title label names ("DebtNext - …") joins the tags; OTHER gives way to it. */
function withLine(tags: LineOfBusiness[], line: LineOfBusiness | undefined): LineOfBusiness[] {
  if (!line || tags.includes(line)) return tags;
  return [...tags.filter((t) => t !== "OTHER"), line];
}

export { contentHash };

export interface ContentRow {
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
  /** D-045: Responsive's alert note. Only a value overwrites; a person's own conditions stay otherwise. */
  usage_conditions?: string | null;
}

export function statements(db: Db) {
  const client = rawClient(db);
  return {
    findAnswer: client.prepare(
      `SELECT content_item_id, title, content_text_or_reference AS body, metadata, usage_count, last_used_at, last_reviewed_at, origin
         FROM content_items WHERE origin_ref = ? AND origin IN ('responsive_export', 'library_doc')`,
    ),
    findByOrigin: client.prepare(
      `SELECT content_item_id FROM content_items WHERE origin = ? AND origin_ref = ?`,
    ),
    current: client.prepare(
      `SELECT title, content_text_or_reference AS body, content_hash, trust_status, metadata, domain_tags, line_of_business_tags, last_reviewed_at, next_review_due_at, content_type
         FROM content_items WHERE content_item_id = ?`,
    ),
    insert: client.prepare(
      `INSERT INTO content_items (content_item_id, title, content_type, content_text_or_reference, content_hash,
         trust_status, line_of_business_tags, domain_tags, origin, origin_ref, usage_count, last_used_at,
         last_reviewed_at, next_review_due_at, metadata, usage_conditions, version, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
    ),
    update: client.prepare(
      `UPDATE content_items SET title = ?, content_type = ?, content_text_or_reference = ?, content_hash = ?,
         line_of_business_tags = ?, domain_tags = ?, origin = ?, usage_count = ?,
         last_used_at = ?, last_reviewed_at = ?, next_review_due_at = ?, metadata = ?,
         usage_conditions = COALESCE(?, usage_conditions), version = version + ?
       WHERE content_item_id = ?`,
    ),
  };
}
export type Statements = ReturnType<typeof statements>;

export function writeRow(db: Db, st: Statements, input: ContentRow, existingId: string | null, correlation_id: string): string {
  const id = existingId ?? randomUUID();
  const current = existingId ? (st.current.get(id) as CurrentRow) : null;
  // Words a person edited in the app (library/edit.ts) outrank the source file's; the rest still refreshes.
  const edited = current ? (JSON.parse(current.metadata || "{}") as { edited_in_app?: unknown }).edited_in_app : undefined;
  const source = keepOneClient(
    keepRestricted(
      keepAppReview(
        keepSetInApp(
          edited && current ? { ...input, title: current.title, body: current.body, metadata: { ...input.metadata, edited_in_app: edited } } : keepRetitle(input, current),
          current,
        ),
        current,
      ),
      current,
    ),
    current,
  );
  const hash = contentHash(source.title, source.body);
  const row = current ? keepEnrichment(source, current, hash) : source;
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
    row.usage_conditions ?? null,
  ];
  // trust_status (args[4]) is set on insert only; a rerun must never undo a human promotion.
  // Unchanged text keeps its version; the tags, usage and review dates still refresh.
  if (current) {
    const changed = current.content_hash !== hash;
    st.update.run(...args.slice(0, 4), ...args.slice(5), changed ? 1 : 0, id);
    // New text under an approved status would vouch for words nobody reviewed.
    if (changed && (APPROVED_TRUST as readonly string[]).includes(current.trust_status)) {
      demoteToReview(db, { content_item_id: id, actor_id: "retrieve.import", note: `The ${row.origin} text changed on re-import.`, correlation_id });
    }
  } else st.insert.run(id, ...args.slice(0, 8), row.origin_ref, ...args.slice(8), new Date().toISOString());
  refreshAnswerLinks(db, [id]);
  indexContentItem(db, {
    content_item_id: id,
    title: row.title,
    body: row.body,
    tags: tagText(row.tag_text, metadataTagText(row.metadata, { derived: true }), row.line_of_business_tags, row.domain_tags),
  });
  return id;
}

type CurrentRow = {
  title: string;
  body: string;
  content_hash: string;
  trust_status: string;
  metadata: string;
  domain_tags: string;
  line_of_business_tags: string;
  last_reviewed_at: string | null;
  next_review_due_at: string | null;
  content_type: string;
};

/**
 * A review recorded in the app sets the review and recheck dates; a re-import of an older
 * source row must not wind them back or blank them. The newer review wins, and its recheck
 * date with it; a side with no recheck date borrows the other's.
 */
/** D-141. A person's restricted mark (or lifting it) outranks the source file; an older client reference starts restricted. */
function keepRestricted(row: ContentRow, current: CurrentRow | null): ContentRow {
  const was = current ? (JSON.parse(current.metadata || "{}") as { restricted?: unknown; restricted_lifted?: unknown }) : null;
  if (was?.restricted) return { ...row, metadata: { ...row.metadata, restricted: was.restricted } };
  if (was?.restricted_lifted) return { ...row, metadata: { ...row.metadata, restricted_lifted: was.restricted_lifted } };
  if (!row.metadata.older_reference) return row;
  return { ...row, metadata: { ...row.metadata, restricted: { reasons: ["client_contacts"], by: "retrieve.import", at: new Date().toISOString() } } };
}

/** D-213. A person's word on whether the answer was written for one client outranks the source file, as the restricted mark does. */
function keepOneClient(row: ContentRow, current: CurrentRow | null): ContentRow {
  const was = current ? (JSON.parse(current.metadata || "{}") as { one_client?: unknown }).one_client : undefined;
  return was ? { ...row, metadata: { ...row.metadata, one_client: was } } : row;
}

function keepAppReview(row: ContentRow, current: CurrentRow | null): ContentRow {
  if (!current?.last_reviewed_at) return row;
  const sourceNewer = !!row.last_reviewed_at && row.last_reviewed_at.slice(0, 10) > current.last_reviewed_at.slice(0, 10);
  if (sourceNewer) return { ...row, next_review_due_at: row.next_review_due_at ?? current.next_review_due_at };
  return { ...row, last_reviewed_at: current.last_reviewed_at, next_review_due_at: current.next_review_due_at ?? row.next_review_due_at };
}

/**
 * D-045. The tagging pass gives an answer whose title isn't a question a plain one and records
 * `metadata.retitled`. While the source title is the one it replaced, a re-import keeps it.
 */
function keepRetitle(row: ContentRow, current: CurrentRow | null): ContentRow {
  if (!current) return row;
  const r = (JSON.parse(current.metadata || "{}") as { retitled?: { from?: unknown; to?: unknown } }).retitled;
  if (!r || typeof r.to !== "string" || r.from !== row.title) return row;
  const alternates = String(row.metadata.alternate_questions ?? "");
  const withFrom = alternates.split("\n").some((a) => a.trim() === r.from) ? alternates : [alternates.trim(), r.from].filter(Boolean).join("\n");
  return { ...row, title: r.to, metadata: { ...row.metadata, retitled: r, alternate_questions: withFrom }, tag_text: `${row.tag_text} ${r.from}` };
}

/**
 * Tags and review dates a person set in the app (bulk edits mark `metadata.set_in_app.<column>`)
 * outrank the source file's, the same way `edited_in_app` keeps the words.
 */
function keepSetInApp(row: ContentRow, current: CurrentRow | null): ContentRow {
  if (!current) return row;
  const set = (JSON.parse(current.metadata || "{}") as { set_in_app?: Record<string, unknown> }).set_in_app;
  if (!set || typeof set !== "object") return row;
  return {
    ...row,
    ...(set.domain_tags ? { domain_tags: JSON.parse(current.domain_tags || "[]") as string[] } : {}),
    ...(set.line_of_business_tags ? { line_of_business_tags: JSON.parse(current.line_of_business_tags || "[]") as string[] } : {}),
    ...(set.next_review_due_at ? { next_review_due_at: current.next_review_due_at } : {}),
    ...(set.content_type ? { content_type: current.content_type as ContentRow["content_type"] } : {}),
    // D-213: a document's valid-through date, entity and person set on its page; the date carries its recheck date with it.
    ...(set.valid_through ? { next_review_due_at: current.next_review_due_at } : {}),
    ...(set.entity && !set.line_of_business_tags ? { line_of_business_tags: JSON.parse(current.line_of_business_tags || "[]") as string[] } : {}),
    metadata: { ...row.metadata, ...keptDocumentFields(set, JSON.parse(current.metadata || "{}") as Record<string, unknown>), set_in_app: set },
  };
}

/** The document fields a person set on the page, as they stand now, for a re-import to keep. */
export function keptDocumentFields(set: Record<string, unknown>, metadata: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (set.valid_through) Object.assign(out, { valid_through: metadata.valid_through ?? null, review_due_basis: metadata.review_due_basis ?? null });
  if (set.entity) out.entity = metadata.entity;
  if (set.person) out.person = metadata.person ?? null;
  return out;
}

/**
 * The tagging pass (D-020, retrieve/enrich.ts) writes `metadata.enrichment` and adds topics;
 * the refine pass (retrieve/refine.ts) writes `metadata.refine` and caches its Jev verdicts in
 * `metadata.refine_judged`. A re-import rebuilds metadata and tags from the source, so it
 * carries them over while the text is the one those passes read. New text drops the
 * enrichment and the fold, and the passes pick the item up again; cached verdicts are keyed
 * by the text they read, so they always carry.
 */
function keepEnrichment(row: ContentRow, current: { metadata: string; domain_tags: string }, hash: string): ContentRow {
  const meta = JSON.parse(current.metadata || "{}") as { enrichment?: { content_hash?: string; topics_added?: string[] }; refine?: { content_hash?: string }; refine_judged?: unknown };
  const carried: Record<string, unknown> = {};
  let domain_tags = row.domain_tags;
  if (meta.enrichment && meta.enrichment.content_hash === hash) {
    carried.enrichment = meta.enrichment;
    // Topics a person set in the app stand as they are.
    if (!(row.metadata.set_in_app as { domain_tags?: unknown } | undefined)?.domain_tags) {
      domain_tags = [...new Set([...domain_tags, ...(meta.enrichment.topics_added ?? [])])];
    }
  }
  if (meta.refine && meta.refine.content_hash === hash) carried.refine = meta.refine;
  if (meta.refine_judged) carried.refine_judged = meta.refine_judged;
  // D-051's caches key on the text they read, so they carry too: a family verdict on the pair's
  // question and answer, the facts check on a hash of the answer it checked.
  const d051 = meta as { family_judged?: unknown; facts_check?: unknown };
  if (d051.family_judged) carried.family_judged = d051.family_judged;
  if (d051.facts_check) carried.facts_check = d051.facts_check;
  if (!Object.keys(carried).length) return row;
  return { ...row, domain_tags, metadata: { ...row.metadata, ...carried } };
}

export interface ImportCounts {
  responsive_rows: number;
  responsive_empty_answers: number;
  library_entries: number;
  /** Library entries with no Responsive row: these get `origin = library_doc`. */
  library_only: number;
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
  /** D-039: the Word export, when it was the spine. */
  responsive_docs?: { files: number; entries: number; repeated: number; empty_answers: number; never_used: number; older_reference: number };
  /** D-039: answers whose Responsive ID the export no longer has: archived if unreviewed, else flagged. */
  not_in_export?: { archived: number; flagged: number; restored: number; refused: number | null };
  refine?: { clusters: number; folded: number; conflicts: number; undecided: number; quality: Record<string, number> };
  /** The library health check after the import (retrieve/health.ts). */
  health?: LibraryHealth;
}

export interface ImportOptions {
  libraryDoc?: string;
  responsive?: readonly string[];
  /** D-039: the Responsive Word export (folders or .docx files). When any is found, the .xlsx files are skipped. */
  responsiveDocs?: readonly string[];
  kbWiki?: string;
  factsRegistry?: string;
  smeList?: string;
  correlation_id?: string;
  /** Called every `progressEvery` rows and at each stage boundary. */
  onProgress?: (message: string) => void;
  progressEvery?: number;
  /** Skip a source whose file or folder isn't there instead of failing, e.g. a dry run of one export. */
  skipMissing?: boolean;
  /** D-045: where answer images are copied. Default `data/library`. */
  libraryFileDir?: string;
}

export async function importAll(db: Db, opts: ImportOptions = {}): Promise<ImportCounts> {
  const paths = { ...DEFAULT_PATHS, ...opts };
  const every = opts.progressEvery ?? 500;
  const say = (m: string) => opts.onProgress?.(m);
  ensureFts(db);
  const st = statements(db);
  const correlation_id = opts.correlation_id ?? randomUUID();
  // D-045: an answer's images, copied out of its Word file. Relationship maps are read once per file.
  const targetsByFile = new Map<string, ReturnType<typeof imageTargets>>();
  const imagesOf = (file: string, ids: readonly string[]) => {
    if (!ids.length) return {};
    if (!targetsByFile.has(file)) targetsByFile.set(file, imageTargets(file));
    return { images: storeAnswerImages(file, ids, targetsByFile.get(file)!, opts.libraryFileDir) };
  };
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

  // Responsive: the spine, one row per ID. The Word export when it is there (D-039), else the June .xlsx files.
  const docFiles = responsiveDocFiles(paths.responsiveDocs ?? []);
  const exportIds = new Set<string>();
  if (docFiles.length) {
    say(`responsive: reading ${docFiles.length} Word export files; the .xlsx files are skipped`);
    const { entries, repeated } = await readResponsiveDocs(docFiles, (f, n) => say(`responsive: ${path.basename(f)}: ${n} entries`));
    const retire = rawClient(db).prepare(`UPDATE content_items SET trust_status = ? WHERE content_item_id = ? AND trust_status = 'imported_unreviewed'`);
    const docs = { files: docFiles.length, entries: entries.length, repeated, empty_answers: 0, never_used: 0, older_reference: 0 };
    for (const { file, record: rec } of entries) {
      const m = rec.metadata;
      const tags = m["Tags"] ?? "";
      const collections = m["Collections"] ?? "";
      const alternates = m["Alternate Questions"] ?? "";
      const status = statusOf(m);
      const older = isOlderReferenceFile(file);
      const used = usedCountOf(m);
      exportIds.add(rec.question_id);
      counts.responsive_rows++;
      if (!rec.answer) docs.empty_answers++;
      if (!used) docs.never_used++;
      if (older) docs.older_reference++;
      const existing = st.findAnswer.get(rec.question_id) as { content_item_id: string } | undefined;
      const tidy = tidyEntry({ question: rec.question, answer: rec.answer, tags, alternates, alert: m["Alert Text"] ?? "" });
      const labelLine = tidy.metadata.labels?.line;
      // Neil calls the reference file older: searchable in the library, not drafted from.
      const trust = status && status !== "ACTIVE" ? "archived" : older ? "stale" : "imported_unreviewed";
      // Trust is set on insert only, so a row an earlier import left unreviewed takes the export's word here.
      if (existing && trust !== "imported_unreviewed") retire.run(trust, existing.content_item_id);
      writeRow(
        db,
        st,
        {
          title: tidy.title,
          content_type: "atomic_answer",
          body: tidy.body,
          trust_status: trust,
          line_of_business_tags: withLine(lobTagsFor(collections, `${tags} ${segmentWords(rec.question)}`), labelLine),
          domain_tags: domainTagsFor(collections, tags, rec.question),
          origin: "responsive_export",
          origin_ref: rec.question_id,
          usage_count: used,
          last_used_at: dateOf(m["Last Used Date"]),
          last_reviewed_at: dateOf(m["Last Reviewed Date"]),
          next_review_due_at: null,
          metadata: {
            tags,
            library_tags: tags,
            collections,
            alternate_questions: tidy.alternates,
            ...tidy.metadata,
            ...imagesOf(file, rec.images),
            // The answer leans on its pictures; the cleanup list asks a person to check they came with it.
            ...(rec.image_dependent ? { image_dependent: true } : {}),
            star_rating: m["Star Rating"] ?? null,
            status: status || null,
            created_date: dateOf(m["Created Date"]),
            responsive_updated: dateOf(m["Last Updated Date (Cannot update)"]),
            // What the export says about the entry beyond its text: kept so a reviewer can see it.
            ...(attachedFilesOf(m).length ? { attached_files: attachedFilesOf(m) } : {}),
            used_in_projects: m["Used in Projects"]?.trim() || null,
            project_name: m["Project Name"]?.trim() || null,
            section_name: m["Section Name"]?.trim() || null,
            created_by: m["Created By (Cannot update)"]?.trim() || null,
            last_updated_by: m["Last Updated By (Cannot update)"]?.trim() || null,
            export_file: path.basename(file),
            ...(older ? { older_reference: true } : {}),
          },
          tag_text: `${tags} ${collections} ${tidy.alternates}`,
          usage_conditions: tidy.usage_conditions,
        },
        existing?.content_item_id ?? null,
        correlation_id,
      );
      if (counts.responsive_rows % every === 0) say(`responsive: ${counts.responsive_rows} rows`);
    }
    counts.responsive_docs = docs;
    counts.responsive_empty_answers = docs.empty_answers;
  } else say("responsive: streaming three .xlsx files");
  const present = (p: string | undefined) => {
    if (p && existsSync(p)) return true;
    if (opts.skipMissing) return false;
    throw new Error(`Import source not found: ${p}`);
  };
  const xlsx = docFiles.length ? [] : paths.responsive.filter((f) => present(f));
  for await (const rec of xlsx.length ? readResponsive([...xlsx]) : []) {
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

  // Library doc: enriches the same IDs with Collections, Star Rating, Status, review dates.
  say("library doc: streaming word/document.xml");
  for await (const rec of present(paths.libraryDoc) ? parseLibraryDoc(paths.libraryDoc) : []) {
    counts.library_entries++;
    if (!rec.question_id) { say(`library doc: entry without Question Id skipped: ${rec.question.slice(0, 80)}`); continue; }
    const m = rec.metadata;
    const status = statusOf(m);
    if (status && status !== "ACTIVE") counts.library_non_active++;
    const existing = st.findAnswer.get(rec.question_id) as
      | { content_item_id: string; title: string; body: string; metadata: string; usage_count: number | null; last_used_at: string | null; last_reviewed_at: string | null; origin: string }
      | undefined;
    const previousMeta: Record<string, unknown> = existing ? (JSON.parse(existing.metadata) as Record<string, unknown>) : {};
    let body = existing?.body ?? "";
    let images: Record<string, unknown> = {};
    if (!body.trim() && rec.answer) {
      body = rec.answer;
      // This doc's words and pictures become the answer, so its read of them replaces any earlier one.
      images = { ...imagesOf(paths.libraryDoc, rec.images), image_dependent: rec.image_dependent || undefined };
      if (existing) counts.library_answer_wins++;
    }
    if (existing) counts.library_enriched++;
    else counts.library_only++;
    const parsedUsed = m["Used Count"] ? Number(m["Used Count"].replace(/,/g, "")) : NaN;
    // This doc is a snapshot; a newer export's count and dates win over its older ones.
    const usedCount = Number.isFinite(parsedUsed) ? Math.max(parsedUsed, existing?.usage_count ?? 0) : (existing?.usage_count ?? null);
    const later = (a: string | null | undefined, b: string | null | undefined) => ([a, b].filter(Boolean).sort().pop() ?? null) as string | null;
    const tags = m["Tags"] ?? "";
    const collections = m["Collections"] ?? "";
    const tidy = tidyEntry({
      question: rec.question,
      answer: body || rec.answer,
      tags,
      alternates: m["Alternate Questions"] || String(previousMeta.alternate_questions ?? ""),
      alert: m["Alert Text"] ?? "",
    });
    writeRow(
      db,
      st,
      {
        title: existing?.title || tidy.title,
        content_type: "atomic_answer",
        body: tidy.body,
        trust_status: status && status !== "ACTIVE" ? "archived" : "imported_unreviewed",
        line_of_business_tags: withLine(lobTagsFor(collections, tags), tidy.metadata.labels?.line),
        domain_tags: domainTagsFor(collections, tags, rec.question),
        origin: (existing?.origin ?? "library_doc") as "responsive_export" | "library_doc",
        origin_ref: rec.question_id,
        usage_count: Number.isFinite(usedCount) ? usedCount : null,
        last_used_at: later(existing?.last_used_at, m["Last Used Date"]),
        last_reviewed_at: later(existing?.last_reviewed_at, m["Last Reviewed Date"]),
        next_review_due_at: recheckDueIso(m["Next Review Date"]),
        metadata: {
          ...previousMeta,
          collections,
          star_rating: m["Star Rating"] ?? null,
          status: status || null,
          library_tags: tags,
          project_name: m["Project Name"] ?? null,
          section_name: m["Section Name"] ?? null,
          alternate_questions: tidy.alternates,
          ...tidy.metadata,
          ...images,
          // D-039: this doc lists every answer used three or more times since 2025-07-01. Ranking reads it.
          heavy_use: { since: "2025-07-01", min_uses: 3 },
        },
        tag_text: `${tags} ${collections} ${tidy.alternates}`,
        usage_conditions: tidy.usage_conditions,
      },
      existing?.content_item_id ?? null,
      correlation_id,
    );
    if (counts.library_entries % every === 0) say(`library doc: ${counts.library_entries} entries`);
  }

  // With the full export loaded, answers it no longer has were deleted or replaced in Responsive.
  if (exportIds.size) {
    const gone = retireMissing(db, exportIds, new Date().toISOString());
    counts.not_in_export = { archived: gone.archived.length, flagged: gone.flagged.length, restored: gone.restored.length, refused: gone.refused };
    if (gone.refused !== null) say(`responsive: ${gone.refused} live answers are missing from the export, too many to be deletions; nothing archived. Check the export is complete.`);
    else say(`responsive: ${gone.archived.length} answers not in the export archived, ${gone.flagged.length} reviewed ones flagged, ${gone.restored.length} back in the export restored`);
  }

  say("kb wiki: reading articles");
  for (const article of present(paths.kbWiki) ? readKbWiki(paths.kbWiki) : []) {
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

  say("facts registry");
  const facts = present(paths.factsRegistry) ? readFactsRegistry(paths.factsRegistry) : [];
  // D-539: a fact a person deleted in the app stays deleted, though the registry file still lists it.
  const deleted = deletedFactIds(db);
  if (facts.some((f) => deleted.has(f.fact_id))) say(`left out ${facts.filter((f) => deleted.has(f.fact_id)).length} facts deleted in the app`);
  const { kept } = writeFactRows(db, facts, { actor_id: "retrieve.import", correlation_id });
  for (const k of kept) say(`${k.label}: the registry file says ${k.file}; the value set in the app, ${k.app}, is kept`);
  counts.facts_rows = facts.length;

  say("sme list");
  if (present(paths.smeList)) await importSmeRoster(db, paths.smeList);

  // Refine (D-027) without a judge: quality flags, duplicates the words alone settle, and
  // Jev verdicts cached by an earlier `scripts/refine-library.ts` run. Model-free.
  say("refine");
  const refined = await refineLibrary(db, null, { correlation_id });
  counts.refine = { clusters: refined.clusters, folded: refined.folded, conflicts: refined.conflicts, undecided: refined.undecided, quality: refined.quality };

  // Tallies straight from the tables, so a rerun reports the real state.
  const client = rawClient(db);
  // D-145: an entry a person deleted doesn't come back with the export row it came from.
  const redeleted = reapplyLibraryDeletes(db);
  if (redeleted) say(`left out ${redeleted} entries deleted in the app`);
  counts.people = (client.prepare(`SELECT COUNT(*) AS n FROM people`).get() as { n: number }).n;
  counts.domain_owners = (client.prepare(`SELECT COUNT(*) AS n FROM domain_owners`).get() as { n: number }).n;
  for (const row of client.prepare(`SELECT origin, COUNT(*) AS n FROM content_items GROUP BY origin`).all() as Array<{ origin: string; n: number }>) {
    counts.by_origin[row.origin] = row.n;
  }
  for (const row of client.prepare(`SELECT trust_status, COUNT(*) AS n FROM content_items GROUP BY trust_status`).all() as Array<{ trust_status: string; n: number }>) {
    counts.by_trust_status[row.trust_status] = row.n;
  }

  // The derived copies checked against the entries, recorded with the import.
  counts.health = libraryHealth(db);
  recordEvent(db, {
    correlation_id,
    event_type: "content.import_completed",
    actor_type: "system",
    actor_id: "retrieve.importAll",
    metadata: counts as unknown as Record<string, unknown>,
  });
  say("import complete");
  return counts;
}

export interface SmeImportResult {
  roster: SmeRoster;
  people_added: number;
  owners_added: number;
  /** Current ownerships closed because the list marks the person as leaving. */
  owners_ended: number;
}

/**
 * SME list -> `people` and `domain_owners`. By-person lists (v3) make the first person named
 * for a domain its primary and the rest contributors; by-subject and by-role lists say the role
 * outright. A person is matched by name and email, and a rerun fills a phone or email the
 * earlier list lacked. Nobody is removed: someone marked leaving keeps their `people` row and
 * older records, and their current ownerships get an `effective_to`, so questions stop
 * routing to them.
 */
export async function importSmeRoster(db: Db, file: string, now = new Date()): Promise<SmeImportResult> {
  const roster = await readSmeRoster(file);
  const everyone = db.select().from(people).all();
  const idByName = new Map<string, string>();
  let people_added = 0;
  let owners_added = 0;
  let owners_ended = 0;
  for (const c of roster.contacts) {
    const existing =
      everyone.find((p) => p.name === c.name && (sameEmail(p.email, c.email) || !c.email || !p.email)) ?? everyone.find((p) => p.name === c.name);
    if (existing) {
      const fill = {
        email: existing.email ?? c.email,
        phone: c.phone ?? existing.phone,
        title: existing.title ?? c.title,
        department: existing.department ?? c.department,
        rfp_responsibility: existing.rfp_responsibility ?? c.rfp_responsibility,
      };
      db.update(people).set(fill).where(eq(people.person_id, existing.person_id)).run();
      idByName.set(c.name, existing.person_id);
      continue;
    }
    const row = db
      .insert(people)
      .values({ name: c.name, email: c.email, phone: c.phone, department: c.department, title: c.title, rfp_responsibility: c.rfp_responsibility })
      .returning()
      .get();
    everyone.push(row);
    idByName.set(c.name, row.person_id);
    people_added++;
  }

  const ended = now.toISOString();
  for (const name of roster.leaving) {
    for (const p of everyone.filter((q) => q.name === name)) {
      owners_ended += db
        .update(domain_owners)
        .set({ effective_to: ended })
        .where(and(eq(domain_owners.person_id, p.person_id), isNull(domain_owners.effective_to)))
        .run().changes;
    }
  }

  const owners = db.select().from(domain_owners).where(isNull(domain_owners.effective_to)).all();
  // D-614: a subject area (topic, subject and line, as the directory keys it) has one current owner. The list never
  // displaces an owner already on file, which a person may have named since; a second owner joins as a contributor.
  const area = (a: { domain: string; subject: string | null; line_of_business: string | null }) => areaKey({ domain: a.domain, subdomain: a.subject, line_of_business: a.line_of_business as LineOfBusiness | null });
  const primaryTaken = new Set(owners.filter((o) => o.role_type === "primary").map(areaKey));
  for (const a of roster.assignments) {
    const person_id = idByName.get(a.name);
    if (!person_id) continue;
    const held = (role: string) => owners.some((o) => o.person_id === person_id && areaKey(o) === area(a) && o.role_type === role);
    if (held(a.role)) continue;
    const role_type = a.role === "primary" && primaryTaken.has(area(a)) ? "contributor" : a.role;
    if (role_type === "primary") primaryTaken.add(area(a));
    if (role_type !== a.role && held(role_type)) continue;
    const row = db
      .insert(domain_owners)
      .values({ person_id, domain: a.domain, subdomain: a.subject, line_of_business: a.line_of_business, role_type })
      .returning()
      .get();
    owners.push(row);
    owners_added++;
  }
  return { roster, people_added, owners_added, owners_ended };
}

export function kbContentType(articleType: string): string {
  if (articleType === "proof") return "fact";
  if (articleType === "regulatory") return "policy_or_control";
  return "narrative";
}

/**
 * KB `governance` + `proof_status` -> `TRUST_STATUS`. An importer never grants any approved
 * status (BR-012, always-human list, D-199): `external-safe` + `verified` still lands as review_needed;
 * the governance signal stays in `metadata` for the human who promotes it via promoteContentItem.
 */
export function kbTrustStatus(governance: string, proofStatus: string): string {
  if (governance === "external-safe" && proofStatus === "verified") return "review_needed";
  if (governance === "needs-verification") return "review_needed";
  if (governance === "internal-only") return "reference_only";
  return "imported_unreviewed";
}

/**
 * Writes registry rows as the import reads them. A name or unit a super admin set in the app stays
 * (D-213), and a fact whose value changed is read again in every answer that states it (D-085).
 */
export function writeFactRows(db: Db, facts: FactRow[], opts: { actor_id: string; correlation_id?: string }): { kept: Array<{ label: string; file: string; app: string }> } {
  const factsBefore = db.select().from(facts_registry).all();
  // D-213: a name or unit a super admin set in the app stays.
  const factsNow = new Map(factsBefore.map((f) => [f.fact_id, f] as const));
  // D-539: a fact a person deleted in the app stays deleted.
  const deleted = deletedFactIds(db);
  // D-574: values set in the app that the file now gives differently, for the import's report.
  const kept: Array<{ label: string; file: string; app: string }> = [];
  for (const fact of facts) {
    if (deleted.has(fact.fact_id)) continue;
    const row = keptFactFields(fact, factsNow.get(fact.fact_id));
    if (row.value_text !== fact.value_text) kept.push({ label: row.label, file: fact.value_text, app: row.value_text });
    db.insert(facts_registry).values(row).onConflictDoUpdate({ target: facts_registry.fact_id, set: row }).run();
  }
  if (factsBefore.length) fanOutFactChanges(db, factsBefore, opts);
  return { kept };
}
