import { clipAtWord } from "@/lib/text/clip";
import { sectionChoice, type FactSectionChoice } from "@/lib/facts/sections";
import { factDeletePreview, statedWords, whyFactStays } from "@/lib/facts/delete";
import { certificationStandards, certificationsShown, companyCertificationsShown, standardFor } from "@/lib/facts/certification";
import { OWN_CERTIFICATION_SETS } from "@/lib/facts/resolve";
import type { CertificationShown, CompanyCertificationShown } from "@/lib/facts/certification-text";
import { lastFactChange } from "@/lib/facts/registry-undo";
import { actorLabel, KIND_TYPE, whoActedOn } from "@/lib/activity/actor-kind";
import { restrictedOf, restrictedWords } from "@/lib/library/restricted";
import { isOutsideSourceId, outsideSource, outsideSourceGone } from "@/lib/retrieve/outside-sources";
import { asc, eq, inArray } from "drizzle-orm";
import { exhibitsOf, questionsOf, versionsOf, type ExhibitView } from "@/lib/exhibits/read";
import type { Db } from "@/lib/domain/db";
import { objectHome } from "@/lib/activity/events";
import { shownLabel } from "@/lib/activity/undid";
import { runDetail, type RunDetail } from "@/lib/activity/ai-run";
import { draftRunReads, type DraftReadLine } from "@/lib/draft/reads";
import { proofOf, registryOverlayView } from "@/lib/governance/registry";
import { actorName } from "@/lib/shell/people";
import { conditionsForUse } from "@/lib/library/entry-acts";
import { entryCleanup, type CleanupLine } from "@/lib/library/cleanup-record";
import type { CleanupFlag } from "@/lib/library/cleanup";
import { cleanupReason } from "@/lib/library/cleanup-reason";
import { companyName, FACT_COMPANIES, factsFor, subjectOfRfp } from "@/lib/facts/resolve";
import { companyValues } from "@/lib/facts/company-value";
import { factStewardship, type Stewardship } from "@/lib/facts/stewardship";
import { neverSetOf, type NeverSet } from "@/lib/library/never-set";
import { peopleWhoLeft } from "@/lib/people/directory";
import { sentSinceCached, usedOf } from "@/lib/library/used";
import {
  ai_runs,
  content_items,
  document_chunks,
  facts_registry,
  package_items,
  people,
  requirements,
  response_items,
  retrieval_snapshots,
  rfp_exhibits,
  source_references,
  workflow_events,
} from "@/lib/domain/schema";

/**
 * WO-UI-05. Pure reads behind the global evidence panel (IA.md call 4).
 * A reference is the `?ev=` value: `<kind>:<id>[:<context>]`.
 *   item:<content_item_id>[:<response_item_id>]   library item, optionally in the frame of one answer
 *   chunk:<package_item_id>:<locator>              package text at a page, cell or paragraph
 *   ref:<source_reference_id>                       a stored source reference, resolved to its chunk
 *   fact:<fact_id>                                  facts registry row
 *   run:<ai_run_id>                                 AI run provenance
 *   event:<sequence or event_id>                    workflow event
 *   page:<package_item_id>:<page>                   one page of an RFP's PDF, with its passages marked (D-196)
 *   exhibit:<exhibit_id>                            one of the RFP's exhibits, its file and what it is tied to (D-222)
 */

export type EvidenceKind = "item" | "chunk" | "ref" | "fact" | "run" | "event" | "page" | "exhibit";
const EVIDENCE_KINDS: readonly EvidenceKind[] = ["item", "chunk", "ref", "fact", "run", "event", "page", "exhibit"];

export interface EvidenceRef {
  kind: EvidenceKind;
  id: string;
  context?: string;
}

export function parseEvidenceRef(value: string | null | undefined): EvidenceRef | null {
  if (!value) return null;
  const first = value.indexOf(":");
  if (first <= 0) return null;
  const kind = value.slice(0, first) as EvidenceKind;
  if (!EVIDENCE_KINDS.includes(kind)) return null;
  const rest = value.slice(first + 1);
  const second = rest.indexOf(":");
  const id = second === -1 ? rest : rest.slice(0, second);
  const context = second === -1 ? undefined : rest.slice(second + 1);
  if (!id) return null;
  return context ? { kind, id, context } : { kind, id };
}

export function formatEvidenceRef(ref: EvidenceRef): string {
  return ref.context ? `${ref.kind}:${ref.id}:${ref.context}` : `${ref.kind}:${ref.id}`;
}

export interface ItemEvidence {
  kind: "item";
  item: {
    content_item_id: string;
    title: string;
    content_type: string;
    trust_status: string;
    line_of_business_tags: string[];
    domain_tags: string[];
    origin: string;
    origin_ref: string | null;
    usage_count: number | null;
    last_used_at: string | null;
    owner_id: string | null;
    /** The owner's name, never the raw id. */
    owner_name: string | null;
    last_reviewed_at: string | null;
    content_hash: string;
    body: string;
    length: number;
    /** What a writer must honour when using it. */
    conditions: string | null;
    /** D-141: why the entry is restricted, in words, or null. */
    restricted: string | null;
    /** Its cleanup flags, open and settled, with names (none on an expert reply). */
    cleanup: CleanupLine[];
    /** What the pass found under each open flag, in one line (cleanup-reason.ts); absent where the name says it all. */
    found: Partial<Record<CleanupFlag, string>>;
    /** A source outside the library (an expert's reply, a writer's words): the panel's tag and label, and whether it was taken back. Null for a library entry. */
    outside: { tag: string; by_label: string; taken_back: string | null; rfp_id: string } | null;
  };
  /** Present when the reference carried an answer: the frame the item was cited in. */
  answer?: {
    response_item_id: string;
    requirement_label: string | null;
    version: number;
    /** 1-based claim numbers citing this item. */
    cited_by_claims: number[];
    /** Rank of this item in the frozen set, if it's in it. */
    rank: number | null;
    frozen_hash: string | null;
    snapshot: Array<{ rank: number; content_item_id: string; title: string; trust_status: string; cited: boolean }> | null;
    facts: FactEvidence["fact"][];
    run: RunEvidence["run"] | null;
  };
}

export interface ChunkEvidence {
  kind: "chunk";
  package_item_id: string;
  file_name: string;
  display_name: string;
  locator: string;
  locator_type: string | null;
  /** The chunk at the locator, plus its neighbours for context. The match is flagged. */
  chunks: Array<{ chunk_id: string; locator_value: string; text: string; match: boolean }>;
  /** The evidence text the extractor recorded, when the reference carried one. */
  evidence_text: string | null;
}

export interface FactEvidence {
  kind: "fact";
  fact: { fact_id: string; label: string; value_text: string; unit: string | null; source: string; governance: string; as_of: string | null; note: string | null };
  /** Registry words: "Verified", "Pending approval: Budish". */
  proof: string;
  /** "D1 overlay, pending sign-off" or "registry". */
  source_label: string;
  supersedes: { fact_id: string; value_text: string } | null;
  superseded_by: { fact_id: string; value_text: string } | null;
  /** D-101. Who keeps it true and when it was last said to be. */
  steward: Stewardship;
  /** D-576. Who chose Never for the fact, and when; null when it is on a cycle. */
  never_set: NeverSet | null;
  /** The directory, for picking an owner. People who left are not offered. */
  people: Array<{ person_id: string; name: string }>;
  /** Whether the person reading edits, as Library › Facts decides it for its rows (`mayEdit` of the shown role); the evidence route sets it. */
  can_edit?: boolean;
  /** D-539, D-574: deleting the fact: refused only for Certifications; the answers that state it are listed, never a stop. */
  delete: {
    /** Why it cannot be deleted (only Certifications), or null. */
    refused: string | null;
    /** D-574: how many Library answers state it, and that a delete stops checking it there; null when none do. */
    stated: string | null;
    answers: Array<{ id: string; title: string }>;
  };
  /** D-547: each TSI company that may keep its own value, with that value, or null when it reads TSI's. */
  companies: Array<{ company: string; name: string; value_text: string | null; reason: string | null }>;
  /** D-579: the value was set in the app with no word on where it comes from (`hasNoSource`). */
  no_source: boolean;
  /** D-553: a certification fact's standard and status, which its panel changes instead of free words. */
  certification: CertificationShown | null;
  /** D-602: on a certification fact, its standard (also when only another set has it), and each company set's position on it. */
  standard: { key: string; name: string; versioned: boolean } | null;
  sets: Array<{ company: string; name: string; position: CompanyCertificationShown | null }>;
  /** D-553: what the compliance check does once this certification fact is deleted, said beside Delete. */
  check_after: string | null;
  /** D-553, Design MUST 5: the last change that still stands, so Undo outlasts its toast. */
  last_change: { batch: string; by: string; at: string; from: string } | null;
  /** D-637: the section it sits in on Library › Facts (null: Other facts) and every section's name; null for a certification, which keeps its own group. */
  section: FactSectionChoice | null;
}

export interface RunEvidence {
  kind: "run";
  /** What it ran on, how it ended, and what people did with it after. */
  detail: RunDetail;
  /** D-194 3d: on a drafting run, what it read about the bid; null on any other run. */
  read: DraftReadLine[] | null;
  run: {
    ai_run_id: string;
    task_id: string;
    task_version: string;
    provider: string;
    model_id: string;
    tier: string | null;
    prompt_hash: string;
    schema_version: string;
    input_tokens: number;
    output_tokens: number;
    cost_usd: number | null;
    latency_ms: number;
    status: string;
    generated_at: string;
    retrieval_snapshot_id: string | null;
  };
}

export interface EventEvidence {
  kind: "event";
  event: {
    sequence: number;
    event_type: string;
    actor_type: string;
    actor_id: string;
    event_at: string;
    previous_state: string | null;
    new_state: string | null;
    reason: string | null;
    related_object_type: string | null;
    related_object_id: string | null;
    metadata: Record<string, unknown>;
  };
  /** "Bid decision recorded". */
  label: string;
  /** A person's name, or the system actor's `module.function`. */
  actor: string;
  /** The stage the event's object lives on. */
  home: { href: string; stage: string } | null;
  /** The AI run the event records or names. */
  run_id: string | null;
}

/** Parsing step 3: a page of the RFP's own PDF, drawn in the panel with the passages the list came from. */
export interface PageEvidence {
  kind: "page";
  rfp_id: string;
  package_item_id: string;
  file_name: string;
  page: number;
}

/** D-222: an exhibit as its preview shows it, with the RFP's questions its finder ties it to. */
export interface ExhibitEvidence {
  kind: "exhibit";
  rfp_id: string;
  exhibit: ExhibitView;
  /** Who added it, by name. */
  added_by: string;
  /** The requirements it is tied to, with their words (the buyer's). */
  tied: Array<{ requirement_id: string; label: string; text: string }>;
  versions: Array<{ version_id: string; n: number; by: string; at: string; how: string }>;
  /** Every question on the RFP, for the finder: id, label and words. */
  questions: Array<{ requirement_id: string; label: string; text: string }>;
}

export interface MissingEvidence {
  kind: "missing";
  message: string;
}

export type Evidence = ItemEvidence | ChunkEvidence | FactEvidence | RunEvidence | EventEvidence | PageEvidence | ExhibitEvidence | MissingEvidence;

const BODY_LIMIT = 6_000;
const missing = (message: string): MissingEvidence => ({ kind: "missing", message });

export function loadEvidence(db: Db, ref: EvidenceRef): Evidence {
  switch (ref.kind) {
    case "item":
      return loadItem(db, ref.id, ref.context);
    case "chunk":
      return loadChunk(db, ref.id, ref.context ?? "", null);
    case "ref": {
      const sr = db.select().from(source_references).where(eq(source_references.source_reference_id, ref.id)).get();
      if (!sr) return missing("No source reference with this id.");
      if (sr.source_object_type !== "package_item") {
        return missing("Only package text opens here for now.");
      }
      return loadChunk(db, sr.source_object_id, sr.locator_value, sr.evidence_text ?? null);
    }
    case "fact":
      return loadFact(db, ref.id);
    case "run":
      return loadRun(db, ref.id);
    case "event":
      return loadEvent(db, ref.id);
    case "page":
      return loadPage(db, ref.id, ref.context);
    case "exhibit":
      return loadExhibit(db, ref.id);
  }
}

const HOW: Record<string, string> = { upload: "uploaded", library: "from the library", ask_file: "attached in Ask", word_import: "from a Word copy", expert_file: "from an expert's link" };

function loadExhibit(db: Db, exhibit_id: string): ExhibitEvidence | MissingEvidence {
  const row = db.select({ rfp_id: rfp_exhibits.rfp_id }).from(rfp_exhibits).where(eq(rfp_exhibits.exhibit_id, exhibit_id)).get();
  const exhibit = row ? exhibitsOf(db, row.rfp_id).find((e) => e.exhibit_id === exhibit_id) : undefined;
  if (!row || !exhibit) return missing("This exhibit is not on the RFP any more.");
  const questions = questionsOf(db, row.rfp_id);
  const words = new Map(questions.map((q) => [q.requirement_id, q.text]));
  return {
    kind: "exhibit",
    rfp_id: row.rfp_id,
    exhibit,
    added_by: actorName(exhibit.added_by),
    tied: exhibit.ties.map((t) => ({ requirement_id: t.requirement_id, label: t.label, text: words.get(t.requirement_id) ?? "" })),
    versions: versionsOf(db, exhibit_id).map((v) => ({ version_id: v.version_id, n: v.n, by: actorName(v.added_by), at: v.added_at, how: HOW[v.how] ?? v.how })),
    questions,
  };
}

function loadPage(db: Db, package_item_id: string, page: string | undefined): PageEvidence | MissingEvidence {
  const f = db.select({ rfp_id: package_items.rfp_id, name: package_items.original_filename, display: package_items.normalized_display_name }).from(package_items).where(eq(package_items.package_item_id, package_item_id)).get();
  if (!f) return missing("No package file with this id.");
  const n = Number(page);
  return { kind: "page", rfp_id: f.rfp_id, package_item_id, file_name: f.name ?? f.display, page: Number.isInteger(n) && n >= 1 ? n : 1 };
}

/** D-547: every company that may keep its own value, in their order, with its value when it keeps one. */
function companiesOf(db: Db, fact_id: string): FactEvidence["companies"] {
  const kept = new Map(companyValues(db, fact_id).map((v) => [v.company, v] as const));
  return FACT_COMPANIES.map((company) => {
    const v = kept.get(company);
    return { company, name: companyName(company), value_text: v?.value_text ?? null, reason: v?.reason ?? null };
  });
}

function loadFact(db: Db, fact_id: string): FactEvidence | MissingEvidence {
  const f = db.select().from(facts_registry).where(eq(facts_registry.fact_id, fact_id)).get();
  if (!f) return missing("No registry fact with this id.");
  const left = peopleWhoLeft(db);
  const v = registryOverlayView(db).find((r) => r.fact_id === fact_id)!;
  return {
    kind: "fact",
    fact: { fact_id: f.fact_id, label: f.label, value_text: f.value_text, unit: f.unit, source: f.source, governance: f.governance, as_of: f.as_of, note: f.note },
    proof: proofOf(v).label,
    source_label: v.source,
    no_source: v.no_source,
    supersedes: v.supersedes,
    superseded_by: v.superseded_by,
    steward: factStewardship(db).get(fact_id)!,
    never_set: neverSetOf(db, { kind: "fact", id: fact_id }),
    people: db
      .select({ person_id: people.person_id, name: people.name })
      .from(people)
      .orderBy(people.name)
      .all()
      .filter((p) => !left.has(p.person_id)),
    delete: deleteOf(db, f.fact_id),
    companies: companiesOf(db, f.fact_id),
    certification: certificationsShown(db).get(f.fact_id) ?? null,
    ...certificationSetsOf(db, f.fact_id),
    check_after: factDeletePreview(db, f.fact_id)?.check_after ?? null,
    last_change: lastFactChange(db, f.fact_id),
    section: sectionChoice(db, f.fact_id),
  };
}

/** D-602: a certification fact's standard and each company set's position on it; nothing for any other fact. */
function certificationSetsOf(db: Db, fact_id: string): Pick<FactEvidence, "standard" | "sets"> {
  const key = certificationStandards(db).get(fact_id);
  const standard = key ? standardFor(key) : null;
  if (!key) return { standard: null, sets: [] };
  return {
    standard: { key, name: standard?.name ?? key, versioned: !!standard?.versioned },
    sets: OWN_CERTIFICATION_SETS.map((company) => ({ company, name: companyName(company), position: companyCertificationsShown(db, company).get(fact_id) ?? null })),
  };
}

function runSummary(r: typeof ai_runs.$inferSelect): RunEvidence["run"] {
  return {
    ai_run_id: r.ai_run_id, task_id: r.task_id, task_version: r.task_version, provider: r.provider, model_id: r.model_id, tier: r.tier,
    prompt_hash: r.prompt_hash, schema_version: r.schema_version, input_tokens: r.input_tokens, output_tokens: r.output_tokens,
    cost_usd: r.cost_usd, latency_ms: r.latency_ms, status: r.status, generated_at: r.generated_at, retrieval_snapshot_id: r.retrieval_snapshot_id,
  };
}

function loadRun(db: Db, ai_run_id: string): RunEvidence | MissingEvidence {
  const r = db.select().from(ai_runs).where(eq(ai_runs.ai_run_id, ai_run_id)).get();
  if (!r) return missing("No AI run with this id.");
  return { kind: "run", run: runSummary(r), detail: runDetail(db, r), read: draftRunReads(db, r) };
}

function loadEvent(db: Db, id: string): EventEvidence | MissingEvidence {
  const e = /^\d+$/.test(id)
    ? db.select().from(workflow_events).where(eq(workflow_events.sequence, Number(id))).get()
    : db.select().from(workflow_events).where(eq(workflow_events.event_id, id)).get();
  if (!e) return missing("No workflow event with this id.");
  const meta = (e.metadata ?? {}) as Record<string, unknown>;
  const person = db.select({ name: people.name }).from(people).where(eq(people.person_id, e.actor_id)).get()?.name;
  // D-447: who acted comes from the id, the same sentence Activity gives (a proposal no press started is Signet's).
  const who = whoActedOn(db, [e], person ? new Map([[e.actor_id, person]]) : new Map())(e);
  return {
    kind: "event",
    event: {
      sequence: e.sequence, event_type: e.event_type, actor_type: KIND_TYPE[who.kind], actor_id: e.actor_id, event_at: e.event_at,
      previous_state: e.previous_state, new_state: e.new_state, reason: e.reason, related_object_type: e.related_object_type,
      related_object_id: e.related_object_id, metadata: e.metadata,
    },
    label: shownLabel(e),
    actor: who.person ?? (who.line ? actorLabel(who) : e.actor_id),
    home: e.rfp_id ? objectHome(e.rfp_id, e.related_object_type, e.event_type) : null,
    run_id: e.related_object_type === "ai_run" ? e.related_object_id : typeof meta.ai_run_id === "string" ? meta.ai_run_id : null,
  };
}

function loadChunk(db: Db, package_item_id: string, locator: string, evidence_text: string | null): ChunkEvidence | MissingEvidence {
  const pi = db.select().from(package_items).where(eq(package_items.package_item_id, package_item_id)).get();
  if (!pi) return missing("No package file with this id.");
  const all = db.select().from(document_chunks).where(eq(document_chunks.package_item_id, package_item_id)).orderBy(asc(document_chunks.ordinal)).all();
  const byLocator = all.findIndex((c) => c.locator_value === locator);
  // A model may cite "Section 2, Key dates" where the text is chunked by page or paragraph: the quote still finds its chunk.
  const at = byLocator !== -1 ? byLocator : quoteAt(all, evidence_text);
  const window = at === -1 ? [] : all.slice(Math.max(0, at - 1), at + 2);
  return {
    kind: "chunk",
    package_item_id,
    file_name: pi.original_filename ?? pi.normalized_display_name,
    display_name: pi.normalized_display_name,
    locator,
    locator_type: at === -1 ? null : all[at].locator_type,
    chunks: window.map((c) => ({ chunk_id: c.chunk_id, locator_value: c.locator_value, text: c.text, match: c.chunk_id === all[at]?.chunk_id })),
    evidence_text,
  };
}

const squashed = (t: string) => t.toLowerCase().replace(/[\u2018\u2019\u201c\u201d"'`]/g, "").replace(/\s+/g, " ").trim();

/** The chunk that says the quote (its first 80 characters), or -1. */
export function quoteAt(chunks: Array<{ text: string }>, quote: string | null): number {
  const q = quote ? squashed(quote).slice(0, 80) : "";
  if (q.length < 12) return -1;
  return chunks.findIndex((c) => squashed(c.text).includes(q));
}

function loadItem(db: Db, content_item_id: string, response_item_id: string | undefined): ItemEvidence | MissingEvidence {
  const reply = isOutsideSourceId(content_item_id) ? outsideSource(db, content_item_id) : null;
  // Gaps item 1: a source outside the library, such as an expert reply cited before it's filed, opens as itself, not as a library entry.
  const c = reply
    ? {
        content_item_id: reply.id, title: reply.title, content_type: reply.content_type, trust_status: "imported_unreviewed",
        line_of_business_tags: [], domain_tags: [], origin: reply.origin, origin_ref: reply.origin_ref,
        usage_count: 0, last_used_at: null, owner_id: null, last_reviewed_at: null,
        content_hash: reply.hash, content_text_or_reference: reply.body, metadata: {},
      }
    : db.select().from(content_items).where(eq(content_items.content_item_id, content_item_id)).get();
  if (!c) return missing(outsideSourceGone(content_item_id)?.panel ?? "No library item with this id.");
  const mark = reply ? null : restrictedOf(c.metadata);
  // D-256: Responsive's count plus each bid sent since, the Library's Used.
  const use = usedOf(c, reply ? undefined : sentSinceCached(db).get(c.content_item_id));
  const out: ItemEvidence = {
    kind: "item",
    item: {
      content_item_id: c.content_item_id, title: c.title, content_type: c.content_type, trust_status: c.trust_status,
      line_of_business_tags: c.line_of_business_tags, domain_tags: c.domain_tags, origin: c.origin, origin_ref: c.origin_ref,
      usage_count: use.total || c.usage_count, last_used_at: use.last, owner_id: c.owner_id,
      owner_name: reply ? reply.by : c.owner_id ? (db.select({ name: people.name }).from(people).where(eq(people.person_id, c.owner_id)).get()?.name ?? actorName(c.owner_id)) : null,
      last_reviewed_at: c.last_reviewed_at,
      content_hash: c.content_hash, body: clipAtWord(c.content_text_or_reference, BODY_LIMIT), length: c.content_text_or_reference.length,
      conditions: reply ? null : conditionsForUse(db, c as typeof content_items.$inferSelect),
      restricted: mark ? restrictedWords(mark) : null,
      cleanup: reply ? [] : entryCleanup(db, c as typeof content_items.$inferSelect, new Map(db.select({ id: people.person_id, name: people.name }).from(people).all().map((p) => [p.id, p.name]))),
      found: {},
      outside: reply ? { tag: reply.tag, by_label: reply.by_label, taken_back: reply.taken_back, rfp_id: reply.rfp_id } : null,
    },
  };
  // D-258 part 3: under each open flag, what the pass found, in the words of the list's reason line.
  for (const l of out.item.cleanup) {
    if (!l.flag || l.settled) continue;
    const why = cleanupReason(l.flag, c.metadata, (id) => db.select({ t: content_items.title }).from(content_items).where(eq(content_items.content_item_id, id)).get()?.t);
    if (why) out.item.found[l.flag] = why;
  }
  if (!response_item_id) return out;
  const ri = db.select().from(response_items).where(eq(response_items.response_item_id, response_item_id)).get();
  if (!ri) return out;
  const req = db.select({ source_label: requirements.source_label }).from(requirements).where(eq(requirements.requirement_id, ri.requirement_id)).get();
  const citedIds = new Set(ri.claims.flatMap((cl) => cl.source_ids));
  const cited_by_claims = ri.claims.flatMap((cl, i) => (cl.source_ids.includes(content_item_id) ? [i + 1] : []));
  const snap = ri.retrieval_snapshot_id
    ? db.select().from(retrieval_snapshots).where(eq(retrieval_snapshots.retrieval_snapshot_id, ri.retrieval_snapshot_id)).get()
    : undefined;
  const entry = snap?.source_set.find((s) => s.content_item_id === content_item_id);
  const factIds = [...new Set(ri.governance_flags.map((f) => f.fact_id).filter((x): x is string => !!x))];
  // D-547: each fact as this answer's RFP reads it (its own, its company's or its line's value), the value its flags were read against.
  const ids = new Set(factIds);
  const read = factIds.length ? factsFor(db, subjectOfRfp(db, ri.rfp_id)).flatMap((c) => (ids.has(c.fact.fact_id) ? [c.fact] : c.superseded && ids.has(c.superseded.fact_id) ? [c.superseded] : [])) : [];
  // A flag that names a row the read no longer chooses still shows that row, as the registry holds it.
  const left = factIds.filter((id) => !read.some((f) => f.fact_id === id));
  const facts = [...read, ...(left.length ? db.select().from(facts_registry).where(inArray(facts_registry.fact_id, left)).all() : [])];
  const run = ri.ai_run_id ? db.select().from(ai_runs).where(eq(ai_runs.ai_run_id, ri.ai_run_id)).get() : undefined;
  out.answer = {
    response_item_id: ri.response_item_id,
    requirement_label: req?.source_label ?? null,
    version: ri.version,
    cited_by_claims,
    rank: entry?.rank ?? null,
    frozen_hash: entry?.content_hash ?? null,
    snapshot: snap
      ? [...snap.source_set].sort((a, b) => a.rank - b.rank).map((s) => ({ rank: s.rank, content_item_id: s.content_item_id, title: s.title, trust_status: s.trust_status, cited: citedIds.has(s.content_item_id) }))
      : null,
    facts: facts.map((f) => ({ fact_id: f.fact_id, label: f.label, value_text: f.value_text, unit: f.unit, source: f.source, governance: f.governance, as_of: f.as_of, note: f.note })),
    run: run ? runSummary(run) : null,
  };
  return out;
}

function deleteOf(db: Db, fact_id: string): FactEvidence["delete"] {
  const p = factDeletePreview(db, fact_id);
  if (!p) return { refused: "That fact is not in the registry any more.", stated: null, answers: [] };
  return { refused: whyFactStays(p), stated: statedWords(p), answers: statedWords(p) ? p.stated_by : [] };
}
