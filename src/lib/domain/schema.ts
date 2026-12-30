import { sql } from "drizzle-orm";
import { blob, customType, index, integer, primaryKey, real, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import { isStoredInstant } from "../time/zone";
import { DELIVERABLE_KINDS, FIXED_PART_TYPES, OUTLINE_ITEM_KINDS } from "../response/kinds";
import type { DocumentFormat } from "../export/format/format";
import * as E from "./enums";

/**
 * Persistence schema. Mirrors the vault's schema files with these
 * demo additions (docs/DECISIONS.md): ai_runs (provenance + cost), retrieval_snapshots,
 * jobs, settings, people, sme_questions, verification_ledger, workflow_events.sequence.
 *
 * Conventions: ids are uuid text minted by the app; datetimes are ISO-8601 text;
 * JSON columns are text with mode json. Rows that came from a model carry `ai_run_id`.
 */

const uuid = () => text().$defaultFn(() => crypto.randomUUID());
const now = () => text().$defaultFn(() => new Date().toISOString());
const json = <T>() => text({ mode: "json" }).$type<T>();
/**
 * A due time (D-164): text in the database, but only an instant that carries its zone is written. A bare
 * day or a clock time with no zone is refused at the write, loudly, so no reader can read it on the wrong clock. Raw SQL is not
 * checked; `zoneless-count.ts` counts what is stored.
 */
const dueTime = customType<{ data: string; driverData: string }>({
  dataType: () => "text",
  toDriver(value) {
    if (typeof value !== "string" || !isStoredInstant(value)) throw new Error(`A due time is stored as an instant with its zone, never "${String(value)}".`);
    return value;
  },
});

export const people = sqliteTable("people", {
  person_id: uuid().primaryKey(),
  name: text().notNull(),
  email: text(),
  /** From the SME list, so a question can reach the expert or their backup by phone. */
  phone: text(),
  department: text(),
  title: text(),
  /** Free text from the SME list: what they answer for. */
  rfp_responsibility: text(),
  /** D-022. Last day away (inclusive), ISO date. Questions route to the backup until then. */
  away_until: text(),
  /** D-164. The IANA zone this person reads times in; null follows the team's zone. */
  time_zone: text(),
  /** D-515. The speed RFPs this person is deal owner on draft at, unless the RFP says otherwise. Null: Standard. */
  drafting_speed: text({ enum: E.DRAFTING_SPEED }),
  /** D-516. Lite or Full, this person's own choice; null follows the default, Full. */
  rfp_view: text({ enum: E.RFP_VIEW }),
  created_at: now().notNull(),
});

/**
 * D-089. A person who can sign in. Only digests are kept: of the password (scrypt) and of the
 * one-time invite link, which is shown once like a review link. `actor_id` is the `first.last` id
 * recorded on everything they do, so Nikki's account keeps the history already filed under hers.
 */
export const accounts = sqliteTable("accounts", {
  person_id: text().primaryKey().references(() => people.person_id),
  actor_id: text().notNull().unique(),
  role: text({ enum: E.ACCOUNT_ROLE }).notNull(),
  password_hash: text(),
  password_set_at: text(),
  invite_hash: text().unique(),
  invite_expires_at: text(),
  invited_by: text(),
  created_at: now().notNull(),
  turned_off_at: text(),
  last_sign_in_at: text(),
  /** Wrong passwords in the window that opened at `failed_since`; ten lock the account until `locked_until`. */
  failed_count: integer().notNull().default(0),
  failed_since: text(),
  locked_until: text(),
});

/**
 * D-090. A policy value a super admin approved or changed in the app. The code's value
 * (src/config/policy.ts) stands until a row names the path; `value_json` null means the code's
 * value, approved as it is.
 */
export const policy_values = sqliteTable("policy_values", {
  path: text().primaryKey(),
  value_json: text({ mode: "json" }),
  approved_by: text().notNull(),
  approved_at: now().notNull(),
  note: text(),
});

/** D-089. A signed-in browser. The cookie holds a random token; only its sha256 is kept. */
export const sessions = sqliteTable(
  "sessions",
  {
    session_hash: text().primaryKey(),
    person_id: text()
      .notNull()
      .references(() => accounts.person_id),
    created_at: now().notNull(),
    expires_at: text().notNull(),
    last_seen_at: text().notNull(),
    revoked_at: text(),
  },
  (t) => [index("sessions_person_idx").on(t.person_id)],
);

/**
 * D-131. Where one person is in getting started: whether they've been welcomed, the tour step
 * to pick up from, the chapters and page hints they've finished with. Keyed by actor id, so it
 * follows a signed-in person to any device, and the demo actor has one when sign-in is off.
 */
export const onboarding = sqliteTable("onboarding", {
  actor_id: text().primaryKey(),
  welcomed_at: text(),
  /** The last tour step opened and not finished, as the URL carries it: "flow.3.<rfp id>". */
  tour_at: text(),
  chapters_done: json<string[]>().notNull().default([]),
  hints_seen: json<string[]>().notNull().default([]),
  /** Getting started hidden before every step was done. */
  checklist_hidden_at: text(),
  updated_at: now().notNull(),
});

/**
 * D-132. A practice RFP made for one person from the app. It stays out of Insights, CRM matching,
 * outcomes, the library's learning and everyone else's lists. Starting over retires it and
 * makes a new one; nothing is deleted.
 */
export const practice_rfps = sqliteTable(
  "practice_rfps",
  {
    rfp_id: text().primaryKey(),
    actor_id: text().notNull(),
    created_at: now().notNull(),
    retired_at: text(),
  },
  (t) => [index("practice_rfps_actor_idx").on(t.actor_id)],
);

export const domain_owners = sqliteTable("domain_owners", {
  domain_owner_id: uuid().primaryKey(),
  person_id: text().notNull().references(() => people.person_id),
  domain: text().notNull(),
  subdomain: text(),
  line_of_business: text({ enum: E.LINE_OF_BUSINESS }),
  role_type: text({ enum: E.DOMAIN_OWNER_ROLE }).notNull(),
  effective_from: now().notNull(),
  effective_to: text(),
});

/**
 * D-408. The departments experts are asked in as a whole (Finance, HR, Compliance and legal, IT, Other). `key` is
 * stable for the five seeded rows, so the gate-category suggestion keeps finding them after a rename; a department a
 * super admin adds has none. Archived departments stay for the record.
 */
export const departments = sqliteTable(
  "departments",
  {
    department_id: uuid().primaryKey(),
    key: text(),
    name: text().notNull(),
    sort: integer().notNull().default(0),
    archived_at: text(),
    created_at: now().notNull(),
  },
  (t) => [uniqueIndex("departments_key").on(t.key)],
);

/** D-408. Who is in a department. A person can be in several; `only_for_lob` limits them to one line of business. Removal ends the row, never deletes it. */
export const department_members = sqliteTable(
  "department_members",
  {
    department_member_id: uuid().primaryKey(),
    department_id: text().notNull().references(() => departments.department_id),
    person_id: text().notNull().references(() => people.person_id),
    only_for_lob: text({ enum: E.LINE_OF_BUSINESS }),
    added_by: text().notNull(),
    added_at: now().notNull(),
    removed_at: text(),
    removed_by: text(),
  },
  (t) => [index("department_members_department").on(t.department_id), index("department_members_person").on(t.person_id)],
);

/**
 * D-409. A gate sent to a department as a whole: one row per gate per department. It counts as one party in the gate's
 * roll-up until the department answers (D-410). Rows end (taken back, moved), never deleted; one open row per gate and
 * department. `send_id` groups the rows of one press, so Download gates can give exactly that send.
 */
export const department_asks = sqliteTable(
  "department_asks",
  {
    department_ask_id: uuid().primaryKey(),
    send_id: text().notNull(),
    department_id: text().notNull().references(() => departments.department_id),
    rfp_id: text().notNull(),
    requirement_id: text().notNull(),
    state: text({ enum: E.DEPARTMENT_ASK_STATE }).notNull().default("open"),
    sent_by: text().notNull(),
    sent_at: now().notNull(),
    due_at: dueTime(),
    moved_to: text(),
    closed_by: text(),
    closed_at: text(),
  },
  (t) => [
    index("department_asks_department").on(t.department_id),
    index("department_asks_rfp").on(t.rfp_id),
    index("department_asks_send").on(t.send_id),
    uniqueIndex("department_asks_one_open").on(t.requirement_id, t.department_id).where(sql`${t.state} = 'open'`),
  ],
);

export const intake_events = sqliteTable("intake_events", {
  intake_event_id: uuid().primaryKey(),
  received_datetime: now().notNull(),
  source_channel: text({ enum: E.INTAKE_SOURCE_CHANNEL }).notNull(),
  source_name: text(),
  sender_name: text(),
  sender_email: text(),
  subject_line: text(),
  raw_message_reference: text(),
  portal_name: text(),
  portal_url: text(),
  state: text({ enum: E.INTAKE_STATE }).notNull().default("received"),
  classification: text({ enum: E.INTAKE_CLASSIFICATION }).notNull().default("unclassified"),
  recommended_action: text({ enum: E.INTAKE_RECOMMENDED_ACTION }),
  recommended_owner_id: text(),
  recommended_line_of_business: text({ enum: E.LINE_OF_BUSINESS }),
  recommendation_confidence: real(),
  recommendation_rationale: text(),
  human_review_required: integer({ mode: "boolean" }).notNull().default(true),
  review_outcome: text({ enum: E.INTAKE_REVIEW_OUTCOME }),
  reviewed_by: text(),
  reviewed_at: text(),
  converted_rfp_id: text(),
  duplicate_of_intake_event_id: text(),
  ai_run_id: text(),
  created_at: now().notNull(),
  updated_at: now().notNull(),
});

export const rfp_opportunities = sqliteTable("rfp_opportunities", {
  rfp_id: uuid().primaryKey(),
  intake_event_id: text().references(() => intake_events.intake_event_id),
  zoho_rfp_record_id: text(),
  zoho_deal_id: text(),
  rfp_name: text().notNull(),
  solicitation_number: text(),
  issuer_name: text().notNull(),
  /** D-219. The buyer's short name ("FAU"), set at intake or from the header. Null: drafts say the issuer's name. */
  client_short_name: text(),
  account_id: text(),
  account_type: text({ enum: E.ACCOUNT_TYPE }).notNull().default("unknown"),
  line_of_business: text({ enum: E.LINE_OF_BUSINESS }).notNull().default("OTHER"),
  /** D-041. The CRM's Entity. Null on rows the backfill couldn't place. */
  entity: text({ enum: E.ENTITY }),
  /** The CRM's RFP Type; from the intake read, the CRM import or a person. Null when nobody said. */
  rfx_type: text({ enum: E.RFX_TYPE }),
  service_scope: json<string[]>().notNull().default([]),
  opportunity_owner_id: text(),
  rfp_lead_id: text(),
  proposal_writer_ids: json<string[]>().notNull().default([]),
  lifecycle_state: text({ enum: E.RFP_LIFECYCLE_STATE }).notNull().default("package_acquisition"),
  package_completeness_state: text({ enum: E.PACKAGE_COMPLETENESS_STATE }).notNull().default("not_started"),
  decision_state: text({ enum: E.DECISION_STATE }).notNull().default("not_started"),
  submission_state: text({ enum: E.SUBMISSION_STATE }).notNull().default("not_started"),
  release_datetime: text(),
  questions_deadline: dueTime(),
  q_and_a_release_datetime: text(),
  pre_bid_datetime: text(),
  /** D-259. When the buyer says it will announce the award; shown with the key dates, never reminded. */
  award_expected_datetime: text(),
  /** Normalized ISO. BR-021: the source text and timezone are kept in extracted_fields. */
  submission_deadline: dueTime(),
  submission_timezone: text(),
  submission_method: json<string[]>().notNull().default([]),
  estimated_annual_value_usd: real(),
  estimated_total_value_usd: real(),
  value_source: text(),
  strategic_value: text({ enum: E.STRATEGIC_VALUE }).notNull().default("unknown"),
  complexity_candidate: text({ enum: E.COMPLEXITY }).notNull().default("unknown"),
  support_tier: text({ enum: E.SUPPORT_TIER }),
  work_started_before_decision: integer({ mode: "boolean" }).notNull().default(false),
  risk_summary: text(),
  /** D-178. How every answer on this RFP should read: drafting and revising follow it. */
  drafting_notes: text(),
  /** D-515. Standard or Full answers on this RFP. Null follows the deal owner's own setting (`draft/speed.ts`). */
  drafting_speed: text({ enum: E.DRAFTING_SPEED }),
  /** Command center fields (BR-020). */
  next_action: text(),
  next_action_due_at: dueTime(),
  /**
   * D-213. A person's next step, set on the handoff card: the words, who set them and when, and what they
   * were written over (D-481 step 5: open work's lead check, or the stage). It holds while `next_action`
   * still reads these words and that item is open (`personNextStep`). `was` is only on lines set before step 5.
   */
  next_action_set: json<{
    text: string;
    by: string;
    at: string;
    over?: { check: string } | { stage: string };
    was?: { next_action: string | null; next_action_due_at: string | null };
  }>(),
  blocker: text(),
  /**
   * D-298. Whether the response carries a compliance matrix, a person's choice at Triage. Off on
   * every RFP until someone turns it on: most buyers don't ask for one.
   */
  matrix_on: integer({ mode: "boolean" }).notNull().default(false),
  /** D-298. The heading the matrix prints after. Null: at the end of the response. */
  matrix_after_requirement_id: text(),
  matrix_by: text(),
  matrix_at: text(),
  created_at: now().notNull(),
  updated_at: now().notNull(),
});

export const package_items = sqliteTable(
  "package_items",
  {
    package_item_id: uuid().primaryKey(),
    rfp_id: text().notNull().references(() => rfp_opportunities.rfp_id),
    source_type: text({ enum: E.PACKAGE_SOURCE_TYPE }).notNull(),
    /** Verbatim, never renamed (BR-007). */
    original_filename: text(),
    normalized_display_name: text().notNull(),
    portal_section_name: text(),
    mime_type: text(),
    checksum: text(),
    source_url: text(),
    downloaded_or_captured_at: now().notNull(),
    captured_by: text().notNull(),
    version_status: text({ enum: E.VERSION_STATUS }).notNull().default("unknown"),
    supersedes_package_item_id: text(),
    required_for_response: integer({ mode: "boolean" }).notNull().default(false),
    /**
     * Whether requirements are read from this file.
     * Null: the app decides from the file's type (`lib/extract/sources.ts`). True or false: a person chose.
     */
    requirements_source: integer({ mode: "boolean" }),
    document_type: text().notNull().default("unknown"),
    capture_completeness: text({ enum: E.CAPTURE_COMPLETENESS }).notNull().default("full"),
    /** Path under data/packages/<rfp_id>/. */
    storage_reference: text().notNull(),
    size_bytes: integer(),
    page_count: integer(),
    /** Set by ingest once text with locators is stored in document_chunks. */
    text_extracted_at: text(),
    ai_run_id: text(),
    /**
     * Undo of adding a file: when and by whom it was taken off the package. The row and the file on disk stay, so a
     * citation still opens it and Undo puts it back. Every reader of an RFP's files leaves a removed file out (`onPackage`).
     */
    removed_at: text(),
    removed_by: text(),
  },
  (t) => [index("package_items_rfp_idx").on(t.rfp_id)],
);

/** Text of a package item, split so every chunk has a locator (page, sheet row, paragraph). */
export const document_chunks = sqliteTable(
  "document_chunks",
  {
    chunk_id: uuid().primaryKey(),
    package_item_id: text().notNull().references(() => package_items.package_item_id),
    rfp_id: text().notNull(),
    ordinal: integer().notNull(),
    locator_type: text({ enum: E.LOCATOR_TYPE }).notNull(),
    locator_value: text().notNull(),
    text: text().notNull(),
    char_count: integer().notNull(),
  },
  (t) => [index("document_chunks_item_idx").on(t.package_item_id, t.ordinal), index("document_chunks_rfp_idx").on(t.rfp_id, t.package_item_id, t.ordinal)],
);

/**
 * Parsing step 1: a file cut into passages by code (`lib/ingest/passages`). Every character the
 * reader took from the file is in exactly one passage; `document_reads` holds the count to check
 * that against. Written beside `document_chunks`, which extraction still reads until step 2.
 * The id is derived from the file, the reader and the words, so reading an unchanged file again
 * gives its passages the same ids.
 */
export const document_passages = sqliteTable(
  "document_passages",
  {
    passage_id: text().primaryKey(),
    package_item_id: text().notNull().references(() => package_items.package_item_id),
    rfp_id: text().notNull(),
    ordinal: integer().notNull(),
    shape: text({ enum: E.PASSAGE_SHAPE }).notNull(),
    /** The file's words, whitespace collapsed; a tab between table cells. */
    text: text().notNull(),
    /** The buyer's number as printed ("1.1.1", "A", "Q12"); null when the file prints none. */
    label: text(),
    /** Where the words after the label start in `text`. */
    body_start: integer().notNull().default(0),
    page: integer(),
    page_end: integer(),
    locator: text().notNull(),
    /** Where it sits: PDF page, text-run ranges and box; Word block; sheet row; text line. */
    anchor: json<import("@/lib/ingest/passages/types").PassageSpan[]>().notNull(),
    /** Font, size, bold, a bold run-in title, list position. */
    style: json<import("@/lib/ingest/passages/types").PassageStyle>().notNull(),
    char_count: integer().notNull(),
  },
  (t) => [index("document_passages_item_idx").on(t.package_item_id, t.ordinal), index("document_passages_rfp_idx").on(t.rfp_id)],
);

/** The latest passage read of each file, and the counts that say whether it took everything. */
export const document_reads = sqliteTable("document_reads", {
  package_item_id: text().primaryKey().references(() => package_items.package_item_id),
  rfp_id: text().notNull(),
  status: text({ enum: E.PASSAGE_READ_STATUS }).notNull(),
  /** "pdfjs-layout@1": which reader and which version of its rules made the passages. */
  reader: text(),
  /** Why a read failed, in words. */
  message: text(),
  /** Non-whitespace characters the reader took from the file, counted before any cutting. */
  source_chars: integer().notNull().default(0),
  /** The same count over the passages. Equal, with every page read, means nothing fell out. */
  passage_chars: integer().notNull().default(0),
  passage_count: integer().notNull().default(0),
  page_count: integer(),
  pages_read: integer(),
  pages_without_text: integer().notNull().default(0),
  capped: integer({ mode: "boolean" }).notNull().default(false),
  read_at: now().notNull(),
});

export const portal_checklists = sqliteTable("portal_checklists", {
  portal_checklist_id: uuid().primaryKey(),
  rfp_id: text().notNull().references(() => rfp_opportunities.rfp_id),
  portal_name: text(),
  portal_url: text(),
  downloadable_files_checked: integer({ mode: "boolean" }).notNull().default(false),
  questionnaire_sections_checked: integer({ mode: "boolean" }).notNull().default(false),
  upload_sections_checked: integer({ mode: "boolean" }).notNull().default(false),
  q_and_a_checked: integer({ mode: "boolean" }).notNull().default(false),
  addenda_checked: integer({ mode: "boolean" }).notNull().default(false),
  submission_instructions_checked: integer({ mode: "boolean" }).notNull().default(false),
  non_downloadable_content_captured: integer({ mode: "boolean" }).notNull().default(false),
  hidden_tabs_or_sections_checked: integer({ mode: "boolean" }).notNull().default(false),
  character_limits_checked: integer({ mode: "boolean" }).notNull().default(false),
  package_complete: integer({ mode: "boolean" }).notNull().default(false),
  known_gaps: json<string[]>().notNull().default([]),
  access_blockers: json<string[]>().notNull().default([]),
  attested_by: text(),
  attested_at: text(),
  last_checked_at: text(),
  new_updates_found: integer({ mode: "boolean" }).notNull().default(false),
});

export const source_references = sqliteTable(
  "source_references",
  {
    source_reference_id: uuid().primaryKey(),
    source_object_type: text({ enum: E.SOURCE_OBJECT_TYPE }).notNull(),
    source_object_id: text().notNull(),
    locator_type: text({ enum: E.LOCATOR_TYPE }).notNull(),
    locator_value: text().notNull(),
    evidence_text: text(),
    checksum: text(),
    captured_at: now().notNull(),
    captured_by: text().notNull(),
  },
  (t) => [index("source_references_object_idx").on(t.source_object_type, t.source_object_id)],
);

/** One row per model call. The provenance envelope and the cost telemetry live here. */
export const ai_runs = sqliteTable(
  "ai_runs",
  {
    ai_run_id: uuid().primaryKey(),
    rfp_id: text(),
    correlation_id: text().notNull(),
    task_id: text().notNull(),
    task_version: text().notNull(),
    kind: text({ enum: ["generate", "judge", "embed"] }).notNull(),
    provider: text({ enum: E.AI_PROVIDER }).notNull(),
    model_id: text().notNull(),
    tier: text({ enum: E.MODEL_TIER }),
    judge_adapter: text({ enum: E.JUDGE_ADAPTER }),
    prompt_hash: text().notNull(),
    schema_version: text().notNull(),
    retrieval_snapshot_id: text(),
    source_reference_ids: json<string[]>().notNull().default([]),
    input_tokens: integer().notNull().default(0),
    output_tokens: integer().notNull().default(0),
    cost_usd: real(),
    latency_ms: integer().notNull().default(0),
    status: text({ enum: ["ok", "cannot_complete_safely", "schema_invalid", "error", "refused_ceiling"] }).notNull(),
    /** Validated output, or the failure object. Kept for the audit trail. */
    output: json<unknown>(),
    error: text(),
    /**
     * D-182. Who the run is charged to: a person's `actor_id`, `agent.<name>`, or `system`. Rows from
     * before it was recorded read as the system's.
     */
    spend_owner: text().notNull().default("system"),
    /** How the act that made the call arrived. Null for system work. */
    via: text({ enum: E.VIA }),
    generated_at: now().notNull(),
  },
  (t) => [
    // D-654: holds every column the RFPs list and Overview add costs from, so neither opens a row and its `output`.
    index("ai_runs_rfp_cost_idx").on(t.rfp_id, t.task_id, t.generated_at, t.cost_usd),
    // The spend check (D-182): a provider's pool since the week started, every call.
    index("ai_runs_provider_idx").on(t.provider, t.generated_at),
    // D-182: a person's week, and an agent's day.
    index("ai_runs_owner_idx").on(t.spend_owner, t.generated_at),
    // The drafting page's cache key and the judge's stored-read lookup.
    index("ai_runs_prompt_idx").on(t.prompt_hash, t.status, t.generated_at),
    index("ai_runs_task_idx").on(t.task_id, t.status),
    // D-661: the newest judge version and the day's judge reads, asked at every Save and every read, without opening a row and its `output`.
    index("ai_runs_judge_idx").on(t.judge_adapter, t.status, t.generated_at, t.model_id),
    // An Ask turn's cost by its correlation id: every conversation the panel loads, and the super admin's trace.
    index("ai_runs_correlation_idx").on(t.correlation_id),
  ],
);

/**
 * The prompt behind a run, so any run can be read back as it was sent. Keyed by the run's
 * own prompt_hash (sha256 of system + user). The system text (the task's instructions) is shared
 * by many runs and kept once in prompt_texts; the user text (the RFP's words, retrieved passages)
 * is kept as plain text, so a person's erasure replaces their details in it as it does in
 * the run's output. Cleared with the AI output after retention.ai_output_days.
 */
export const prompts = sqliteTable(
  "prompts",
  {
    prompt_hash: text().primaryKey(),
    task_id: text().notNull(),
    task_version: text().notNull(),
    system_hash: text().notNull(),
    user: text().notNull(),
    created_at: now().notNull(),
  },
  (t) => [index("prompts_created_idx").on(t.created_at)],
);

/** A task's system prompt, once per distinct text. */
export const prompt_texts = sqliteTable("prompt_texts", {
  text_hash: text().primaryKey(),
  text: text().notNull(),
  created_at: now().notNull(),
});

/** Phase 1 of two-phase retrieval: the frozen source set the drafter sees. */
export const retrieval_snapshots = sqliteTable("retrieval_snapshots", {
  /** sha256 over the ordered (content_item_id, content_hash) pairs. */
  retrieval_snapshot_id: text().primaryKey(),
  rfp_id: text().notNull(),
  requirement_id: text().notNull(),
  query: text().notNull(),
  filters: json<Record<string, unknown>>().notNull().default({}),
  /** Ordered set. rank after reranking; lexical_rank before. */
  source_set: json<
    Array<{
      content_item_id: string;
      content_hash: string;
      rank: number;
      lexical_rank: number;
      score: number | null;
      title: string;
      trust_status: string;
      usage_count: number | null;
    }>
  >().notNull(),
  created_at: now().notNull(),
});

export const extracted_fields = sqliteTable(
  "extracted_fields",
  {
    extracted_field_id: uuid().primaryKey(),
    rfp_id: text().notNull().references(() => rfp_opportunities.rfp_id),
    field_name: text().notNull(),
    extracted_value: text(),
    normalized_value: text(),
    confidence: real().notNull(),
    status: text({ enum: E.EXTRACTED_FIELD_STATUS }).notNull(),
    source_reference_ids: json<string[]>().notNull().default([]),
    human_value: text(),
    confirmed_by: text(),
    confirmed_at: text(),
    notes: text(),
    ai_run_id: text(),
    created_at: now().notNull(),
  },
  (t) => [index("extracted_fields_rfp_idx").on(t.rfp_id)],
);

export const requirements = sqliteTable(
  "requirements",
  {
    requirement_id: uuid().primaryKey(),
    rfp_id: text().notNull().references(() => rfp_opportunities.rfp_id),
    parent_requirement_id: text(),
    ordinal: integer().notNull().default(0),
    requirement_text: text().notNull(),
    normalized_requirement: text().notNull(),
    category: text().notNull(),
    kind: text({ enum: ["question", "instruction", "lead_in", "boilerplate", "heading"] }).notNull().default("question"),
    /** D-174: for kind "heading", its level in the RFP's outline, 1 to 3. Null on every other kind. */
    heading_level: integer(),
    /**
     * D-587: the person who last set or confirmed the heading's level, and when. A level a person set beats
     * every guess the outline walk makes (`lib/extract/outline.ts`). Only a person's act writes it, never a read.
     */
    heading_level_by: text(),
    heading_level_at: text(),
    mandatory_level: text({ enum: E.MANDATORY_LEVEL }).notNull().default("unknown"),
    response_type: text({ enum: E.RESPONSE_TYPE }).notNull().default("narrative"),
    character_limit: integer(),
    page_limit: real(),
    evaluation_weight: real(),
    source_label: text(),
    /** For XLSX fill-in-place: sheet name and cell of the answer slot. */
    answer_slot: json<{
      sheet: string;
      cell: string;
      /** D-451: the workbook's checksum when the reader set the slot. */
      checksum?: string;
      /**
       * D-451: the row's X cells, when the sheet has the buyer's mark columns; cost_label is that column's header, in the buyer's words. A two-mark sheet (Meets / Does Not Meet) has no partial cell, and `words` holds its headers.
       * D-593: `one_cell` when every mark is one cell that takes the chosen word from the buyer's dropdown list; `words` holds the list's words, in its order.
       */
      marks?: { partial?: string; fully: string; no: string; cost?: string; cost_label?: string; words?: { partial?: string; fully: string; no: string }; one_cell?: true };
      /** D-563: the answer cell's header, in the buyer's words ("REFERENCE #1"). */
      label?: string;
      /** D-563: the row's other cells to fill, each with its header in the buyer's words ("REFERENCE #2", "Fee Structure & Rate"). */
      fields?: Array<{ cell: string; label: string }>;
    } | null>(),
    /**
     * D-243: where its answer goes, as a person set or confirmed it. Null: its heading's, or else the
     * app's suggestion (`lib/extract/destinations.ts`), which is never stored.
     */
    destination: text({ enum: E.ANSWER_DESTINATION }),
    destination_by: text(),
    destination_at: text(),
    /**
     * D-248: where the RFP's own instructions say this row's answers go (AI-TASK-039), with the words
     * that say so, copied from the instruction row. A suggestion only: a person's destination wins.
     */
    place_read: json<{ value: "word" | "spreadsheet" | "buyer_form" | "portal"; quote: string; from_requirement_id: string; ai_run_id: string } | null>(),
    /**
     * D-261: on a heading, how a person said it prints (`lib/extract/heading-print.ts`). Null: a call
     * carried from the same words on another RFP, else the app's default, worked out each time.
     */
    heading_print: text({ enum: E.HEADING_PRINT }),
    proposed_domain_owner_id: text(),
    /**
     * D-509: the expert a person chose for the row, a person or a department, never both. With `expert_set_by` null nobody
     * chose and the row shows Signet's suggestion (`coverLookup`); with it set and both ids null, a person chose no expert.
     * Read through `questionExperts` (`lib/write/experts.ts`), never directly.
     */
    expert_person_id: text().references(() => people.person_id),
    expert_department_id: text().references(() => departments.department_id),
    expert_set_by: text(),
    expert_set_at: text(),
    status: text({ enum: E.REQUIREMENT_STATUS }).notNull().default("unreviewed"),
    source_reference_ids: json<string[]>().notNull().default([]),
    ai_run_id: text(),
    /**
     * Parsing step 2: the passages (`document_passages`) the row's words were copied from, in order;
     * more than one when the read joined a clause the reader cut in two. Empty on a row a person
     * added, and on rows read before passages existed.
     */
    passage_ids: json<string[]>().notNull().default([]),
    /**
     * When the two independent reads disagree on whether the row is a question, the kind the read that
     * didn't call it one gave (heading or furniture only from the first read). The row is listed as a
     * question and waits for a person to confirm its kind. Null when the reads agree.
     */
    second_read_kind: text({ enum: ["question", "instruction", "boilerplate", "heading", "furniture"] }),
    /**
     * D-298. Whether the row prints in the compliance matrix, as a person ticked it. Null: the default
     * (`lib/export/matrix.ts`), which prints mandatory and required questions and instructions.
     */
    matrix_print: integer({ mode: "boolean" }),
    /**
     * D-342. Whether a question's words and label print in the Word response above its answer, as a
     * writer set it. Null: included (the usual). False: only the answer prints, in its place.
     */
    question_print: integer({ mode: "boolean" }),
    /** D-298. What the matrix's Comply column says, as a person set it. Null: not set. */
    matrix_comply: text({ enum: E.MATRIX_COMPLY }),
    /**
     * D-333. On a Checkbox question, the options whose boxes TSI marks, by the option's words as read
     * from the question (`lib/write/checkbox-options.ts`). Null: no box marked.
     */
    options_chosen: json<string[]>(),
    /** D-451. The X a person chose for the buyer's spreadsheet: one of its three columns. Null: not marked. */
    sheet_mark: text({ enum: E.SHEET_MARK }),
    sheet_mark_by: text(),
    sheet_mark_at: text(),
    /**
     * D-593. Signet's suggested mark (AI-TASK-055), never the mark itself: a person presses Use this. `hash` is the answer's
     * words and the row's mark choices it was read for (`lib/write/suggested-mark.ts`); a different hash is an old suggestion.
     */
    sheet_mark_suggested: json<{ mark: (typeof E.SHEET_MARK)[number] | null; reason: string; quote: string; hash: string; ai_run_id: string; at: string }>(),
    /** D-451. The buyer's Additional cost column, as a person chose it. Null: not chosen, and the cell stays empty. */
    sheet_cost: integer({ mode: "boolean" }),
    sheet_cost_by: text(),
    sheet_cost_at: text(),
    created_at: now().notNull(),
  },
  (t) => [index("requirements_rfp_idx").on(t.rfp_id, t.ordinal)],
);

/**
 * D-298. A person's word that a question (or a heading such as "Exhibit D") answers a row of the
 * compliance matrix. Never deleted: unlinking stamps `removed_*`, so the matrix's history stays.
 */
export const requirement_links = sqliteTable(
  "requirement_links",
  {
    link_id: uuid().primaryKey(),
    rfp_id: text().notNull().references(() => rfp_opportunities.rfp_id),
    requirement_id: text().notNull().references(() => requirements.requirement_id),
    answered_by_requirement_id: text().notNull().references(() => requirements.requirement_id),
    confirmed_by: text().notNull(),
    confirmed_at: now().notNull(),
    removed_by: text(),
    removed_at: text(),
  },
  (t) => [index("requirement_links_rfp_idx").on(t.rfp_id, t.requirement_id)],
);

/**
 * D-573. A document the buyer asks TSI to send (`lib/response/kinds.ts`), as a person or Signet set it
 * out. An RFP with none stored has one, the narrative read from its rows (`lib/response/outline.ts`).
 * Never deleted: taking one off stamps `removed_at`, so Undo can put it back.
 */
export const deliverables = sqliteTable(
  "deliverables",
  {
    deliverable_id: uuid().primaryKey(),
    rfp_id: text().notNull().references(() => rfp_opportunities.rfp_id),
    kind: text({ enum: DELIVERABLE_KINDS }).notNull(),
    name: text().notNull(),
    /** The buyer's file it fills or sends back, for a buyer spreadsheet or form. */
    source_package_item_id: text(),
    /** D-575: its own document format; null takes the RFP's. */
    format: json<DocumentFormat>(),
    position: integer().notNull().default(0),
    /** Counts every write, so Undo puts it back only while nobody changed it since. */
    version: integer().notNull().default(1),
    created_by: text().notNull(),
    updated_by: text().notNull(),
    removed_at: text(),
    created_at: now().notNull(),
  },
  (t) => [index("deliverables_rfp_idx").on(t.rfp_id)],
);

/**
 * D-573. One item of a deliverable's outline: a section, an answer, a fixed part or a grid, in a tree
 * (`parent_item_id`, `position` among its siblings). The RFP's rows are never moved or joined for it.
 * An answer keeps its draft on a question row (`requirement_id`), and the RFP rows it covers are that
 * row's compliance matrix links (D-298); an item with no such row keeps its covers in `covers`.
 * Never deleted: taking one off stamps `removed_at`.
 */
export const outline_items = sqliteTable(
  "outline_items",
  {
    item_id: uuid().primaryKey(),
    rfp_id: text().notNull().references(() => rfp_opportunities.rfp_id),
    deliverable_id: text().notNull().references(() => deliverables.deliverable_id),
    parent_item_id: text(),
    position: integer().notNull().default(0),
    kind: text({ enum: OUTLINE_ITEM_KINDS }).notNull(),
    /** The words it prints: a heading's, a question's, a lead-in's, or a fixed part's name. */
    words: text().notNull().default(""),
    /** The label the RFP prints before the words ("A.", "3.2"). Null: none. */
    label: text(),
    /** On an answer: whether the question's words print above it. False: only the answer prints. */
    print_words: integer({ mode: "boolean" }).notNull().default(true),
    fixed_type: text({ enum: FIXED_PART_TYPES }),
    /** The RFP row it stands for: an answer's question, which holds its draft; a section's heading; a form line's question. */
    requirement_id: text().references(() => requirements.requirement_id),
    /** A section's or a matrix's Word heading level. Null: one below its parent section. */
    level: integer(),
    /** D-261: on a section that prints inside the response only, its TSI Heading level. */
    inside: integer(),
    /** The RFP set it as a bulleted item. */
    bullet: integer({ mode: "boolean" }).notNull().default(false),
    /** D-452: rows a person joined, printed line by line. */
    joined: integer({ mode: "boolean" }).notNull().default(false),
    /** The RFP rows an item with no question row covers, such as a grid's rows. */
    covers: json<string[]>().notNull().default([]),
    /** Counts every write, so Undo puts it back only while nobody changed it since. */
    version: integer().notNull().default(1),
    created_by: text().notNull(),
    updated_by: text().notNull(),
    removed_at: text(),
    created_at: now().notNull(),
  },
  (t) => [index("outline_items_rfp_idx").on(t.rfp_id, t.deliverable_id), index("outline_items_requirement_idx").on(t.requirement_id)],
);

/**
 * D-298. What a compliance matrix row says where no question answers it: content the buyer reads,
 * drafted from the library with citations and approved by a person like an answer. Its own table so
 * nothing that reads answers (Word, the buyer's spreadsheet, Submit's checks, the library) takes a
 * note for one. One row per version; a new version is a new row.
 */
export const matrix_notes = sqliteTable(
  "matrix_notes",
  {
    note_id: uuid().primaryKey(),
    rfp_id: text().notNull().references(() => rfp_opportunities.rfp_id),
    requirement_id: text().notNull().references(() => requirements.requirement_id),
    version: integer().notNull().default(1),
    note_text: text().notNull(),
    status: text({ enum: ["drafted", "approved"] }).notNull().default("drafted"),
    source_content_item_ids: json<string[]>().notNull().default([]),
    claims: json<Array<{ claim_text: string; source_ids: string[]; support_class: string }>>().notNull().default([]),
    ai_run_id: text(),
    edited_by: text(),
    edited_at: text(),
    approved_by: text(),
    approved_at: text(),
    created_at: now().notNull(),
  },
  (t) => [uniqueIndex("matrix_notes_req_version_idx").on(t.requirement_id, t.version), index("matrix_notes_rfp_idx").on(t.rfp_id)],
);

/**
 * Parsing step 2. One row per file per requirements read: how many of the file's passages the read
 * accounted for, and which it didn't. Append-only; the newest row per file is the current count.
 */
export const requirement_reads = sqliteTable(
  "requirement_reads",
  {
    requirement_read_id: uuid().primaryKey(),
    rfp_id: text().notNull().references(() => rfp_opportunities.rfp_id),
    package_item_id: text().notNull().references(() => package_items.package_item_id),
    correlation_id: text().notNull(),
    /** Every passage of the file, page furniture included. */
    passage_count: integer().notNull(),
    /** Passages given a kind (or page furniture), so nothing about them is unknown. */
    accounted: integer().notNull(),
    /** Passages no read gave a kind: the read isn't done while any are left. */
    unaccounted_ids: json<string[]>().notNull().default([]),
    /** Passages the first read called page furniture (no row), so a person can see them; the reader's own furniture isn't listed. */
    furniture_ids: json<string[]>().notNull().default([]),
    /** Passage count by what the read said each is: question, instruction, heading, boilerplate, furniture, joined. */
    by_kind: json<Record<string, number>>().notNull().default({}),
    /** Rows the two reads disagreed on, waiting for a person to confirm the kind. */
    disagreements: integer().notNull().default(0),
    /** Answers that named a passage the read wasn't given, refused. */
    refused: integer().notNull().default(0),
    /** Why the file has no passages to account for, in words; null when it has them. */
    message: text(),
    complete: integer({ mode: "boolean" }).notNull(),
    read_at: now().notNull(),
  },
  (t) => [index("requirement_reads_rfp_idx").on(t.rfp_id, t.package_item_id)],
);

/**
 * Parsing step 3 (D-196): a person's word that a file's requirements list matches the RFP, given
 * beside the page. One row per confirm, never changed: the latest for a file is the one that counts,
 * and only while it names that file's latest requirements read. A later read asks for a fresh one.
 */
export const requirement_confirmations = sqliteTable(
  "requirement_confirmations",
  {
    requirement_confirmation_id: uuid().primaryKey(),
    rfp_id: text().notNull().references(() => rfp_opportunities.rfp_id),
    package_item_id: text().notNull().references(() => package_items.package_item_id),
    /** The read the person confirmed the list of. */
    requirement_read_id: text().notNull().references(() => requirement_reads.requirement_read_id),
    confirmed_by: text().notNull(),
    confirmed_at: now().notNull(),
    /** The file's rows when it was confirmed, and how many of them were questions. */
    rows: integer().notNull(),
    questions: integer().notNull(),
  },
  (t) => [index("requirement_confirmations_rfp_idx").on(t.rfp_id, t.package_item_id)],
);

/**
 * D-204: comments on an answer's words. A thread is its root and flat replies in `ordinal` order;
 * the root points at itself in `thread_id` and alone carries the anchor and the state. A thread
 * belongs to the question, not to one version: the anchor is the quoted words as they stood at
 * `anchor_version`, found again in the latest words when a page draws it. An edit keeps the
 * earlier words in `history`; a withdrawal hides the row and keeps it. Nothing is deleted.
 */
export const answer_comments = sqliteTable(
  "answer_comments",
  {
    comment_id: uuid().primaryKey(),
    rfp_id: text().notNull().references(() => rfp_opportunities.rfp_id),
    requirement_id: text().notNull().references(() => requirements.requirement_id),
    thread_id: text().notNull(),
    ordinal: integer().notNull().default(0),
    /** The root's: the version its words were quoted from, the words, and where they began in that version's text. Empty quote: the whole answer. */
    anchor_version: integer(),
    anchor_quote: text().notNull().default(""),
    anchor_start: integer(),
    body: text().notNull(),
    /** Each earlier body, with who replaced it and when. */
    history: json<Array<{ body: string; by: string; at: string }>>().notNull().default([]),
    /** A person's actor id (`first.last`), or null for a name typed in Word with no account behind it. */
    author_id: text(),
    author_name: text().notNull(),
    via: text({ enum: E.COMMENT_VIA }).notNull().default("app"),
    /** Who the comment asks something of: anyone on People. */
    for_person_id: text(),
    created_at: now().notNull(),
    state: text({ enum: E.COMMENT_STATE }).notNull().default("open"),
    resolved_by: text(),
    resolved_at: text(),
    resolved_note: text(),
    withdrawn_at: text(),
    /** The Word upload a comment came back in, and the key that ties a Word comment to this row across trips. */
    document_import_id: text(),
    word_key: text(),
  },
  (t) => [index("answer_comments_rfp_idx").on(t.rfp_id, t.requirement_id), uniqueIndex("answer_comments_thread_idx").on(t.thread_id, t.ordinal)],
);

/**
 * D-196: RFPs Draft doesn't hold for a confirmed requirements list, because they were drafting (or
 * further on) when the hold arrived. Filled once, by migration 0049; nothing adds rows after.
 */
export const draft_gate_exempt = sqliteTable("draft_gate_exempt", {
  rfp_id: text().primaryKey().references(() => rfp_opportunities.rfp_id),
  /** The RFP's stage when the hold arrived. */
  lifecycle_state: text().notNull(),
  recorded_at: now().notNull(),
});

export const required_artifacts = sqliteTable("required_artifacts", {
  required_artifact_id: uuid().primaryKey(),
  rfp_id: text().notNull().references(() => rfp_opportunities.rfp_id),
  name: text().notNull(),
  source_reference_ids: json<string[]>().notNull().default([]),
  provided: integer({ mode: "boolean" }).notNull().default(false),
  /** The library document attached for it (D-021), when it came from the library. */
  content_item_id: text(),
  /** Who marked it provided, and when. Null while it isn't. */
  provided_by: text(),
  provided_at: text(),
  ai_run_id: text(),
  /** D-150: what AI-TASK-033 read it as. Null until it is sorted. */
  kind: text({ enum: E.REQUIRED_FORM_KIND }),
  timing: text({ enum: E.REQUIRED_FORM_TIMING }),
  /** Plain words when timing is only_if ("if bidding an alternate brand"). */
  condition: text(),
  /** The row this one repeats. A merged row never shows or counts. */
  merged_into: text(),
  sorted_ai_run_id: text(),
  /** D-222: the RFP's own exhibit attached for it, when it came from Exhibits rather than the library. */
  exhibit_id: text(),
  /** D-250: where a person said it goes out: a Word appendix, or a file we upload. Null takes the suggestion (exhibit-place.ts). */
  goes_in: text({ enum: E.EXHIBIT_PLACE }),
  /**
   * D-412: where a person said the form is in the RFP: the heading it sits under (null for a form that is its own
   * file), the file, and its pages as they chose them. The pages are stored, so Read again never moves them.
   */
  form_place: json<{ requirement_id: string | null; package_item_id: string; from_page: number; to_page: number; by: string; at: string }>(),
});

export const requirement_gates = sqliteTable(
  "requirement_gates",
  {
    gate_id: uuid().primaryKey(),
    rfp_id: text().notNull().references(() => rfp_opportunities.rfp_id),
    requirement_id: text().notNull().references(() => requirements.requirement_id),
    gate_category: text().notNull(),
    system_classification: text({ enum: E.GATE_SYSTEM_CLASSIFICATION }).notNull(),
    system_rationale: text().notNull(),
    confidence: real().notNull(),
    source_reference_ids: json<string[]>().notNull().default([]),
    final_disposition: text({ enum: E.GATE_FINAL_DISPOSITION }).notNull().default("unresolved"),
    decided_by: text(),
    decided_at: text(),
    decision_notes: text(),
    ai_run_id: text(),
    /**
     * D-402: a "Select one" group a person made one gate. Every choice row, this gate's own first, in order; null on a
     * gate with no choices. The other rows' gates are recorded Not a gate. The expert names which choice is true.
     */
    choice_requirement_ids: json<string[]>(),
    /**
     * D-584: the gate's group, a department on People, as a person chose it. Only a person's choice is stored; with
     * none, every screen shows Signet's suggestion (`suggestedGroup`), marked suggested. Signet never writes it.
     */
    department_id: text().references(() => departments.department_id),
    department_set_by: text(),
    department_set_at: text(),
  },
  // D-555: Today and the RFP pages join gates to their requirement; without this SQLite built a throwaway index on every read.
  (t) => [index("requirement_gates_rfp_idx").on(t.rfp_id), index("requirement_gates_requirement_idx").on(t.requirement_id)],
);

export const triage_decision_packages = sqliteTable(
  "triage_decision_packages",
  {
    decision_package_id: uuid().primaryKey(),
    rfp_id: text().notNull().references(() => rfp_opportunities.rfp_id),
    version: integer().notNull().default(1),
    package_completeness_summary: text().notNull(),
    executive_summary: text().notNull(),
    gate_summary: json<Record<string, unknown>>().notNull(),
    attractiveness_summary: json<Record<string, unknown>>().notNull(),
    delivery_feasibility_summary: json<Record<string, unknown>>().notNull(),
    risk_summary: json<Record<string, unknown>>().notNull(),
    missing_information: json<string[]>().notNull().default([]),
    recommended_decision: text({ enum: E.PURSUIT_DECISION }).notNull(),
    recommended_support_tier: text({ enum: E.SUPPORT_TIER }).notNull(),
    recommendation_confidence: real().notNull(),
    /** Judge scores per dimension so weight sliders re-rank without a model call. */
    dimension_scores: json<Record<string, number>>().notNull().default({}),
    material_assumptions: json<string[]>().notNull().default([]),
    required_decision_owner_id: text(),
    decision_due_at: dueTime(),
    source_reference_ids: json<string[]>().notNull().default([]),
    ai_run_id: text(),
    generated_at: now().notNull(),
  },
  (t) => [uniqueIndex("triage_pkg_rfp_version_idx").on(t.rfp_id, t.version)],
);

export const bid_decisions = sqliteTable("bid_decisions", {
  bid_decision_id: uuid().primaryKey(),
  rfp_id: text().notNull().references(() => rfp_opportunities.rfp_id),
  decision: text({ enum: E.PURSUIT_DECISION }).notNull(),
  decision_source: text({ enum: E.DECISION_SOURCE }).notNull(),
  /** Always a human (BR-002). */
  decision_owner_id: text().notNull(),
  decided_at: now().notNull(),
  rationale: text().notNull(),
  conditions: json<string[]>().notNull().default([]),
  /** Kept even when overridden (BR-005). */
  system_recommendation: text({ enum: E.PURSUIT_DECISION }).notNull(),
  decision_package_id: text(),
  override_flag: integer({ mode: "boolean" }).notNull().default(false),
  override_reason: text(),
  evidence_reference_ids: json<string[]>().notNull().default([]),
  next_action: text().notNull(),
});

export const pre_decision_work_authorizations = sqliteTable("pre_decision_work_authorizations", {
  authorization_id: uuid().primaryKey(),
  rfp_id: text().notNull().references(() => rfp_opportunities.rfp_id),
  authorized_by: text().notNull(),
  authorized_at: now().notNull(),
  decision_due_at: dueTime().notNull(),
  permitted_task_types: json<string[]>().notNull().default([]),
  prohibited_task_types: json<string[]>().notNull().default([]),
  effort_cap_hours: real().notNull(),
  actual_effort_hours: real().notNull().default(0),
  expiration_at: text().notNull(),
  escalation_owner_id: text().notNull(),
  status: text({ enum: E.PRE_DECISION_AUTH_STATUS }).notNull().default("active"),
});

export const support_tier_assignments = sqliteTable("support_tier_assignments", {
  support_tier_assignment_id: uuid().primaryKey(),
  rfp_id: text().notNull().references(() => rfp_opportunities.rfp_id),
  recommended_tier: text({ enum: E.SUPPORT_TIER }).notNull(),
  recommendation_rationale: text(),
  assigned_tier: text({ enum: E.SUPPORT_TIER }).notNull(),
  assigned_by: text().notNull(),
  assigned_at: now().notNull(),
  override_flag: integer({ mode: "boolean" }).notNull().default(false),
  override_reason: text(),
  service_package_version: text().notNull().default("proposed-1.0.0"),
  deliverables: json<string[]>().notNull().default([]),
  capacity_impact: text().notNull().default(""),
  ai_run_id: text(),
  /** D-558. When Undo of Confirm tier and plan took this assignment back; the row stays as history. Read through `currentTierAssignment`. */
  withdrawn_at: text(),
});

export const project_milestones = sqliteTable(
  "project_milestones",
  {
    milestone_id: uuid().primaryKey(),
    rfp_id: text().notNull().references(() => rfp_opportunities.rfp_id),
    milestone_type: text().notNull(),
    title: text().notNull(),
    planned_at: dueTime().notNull(),
    actual_at: text(),
    status: text({ enum: E.MILESTONE_STATUS }).notNull().default("not_started"),
    owner_id: text(),
    owner_role: text(),
    source_deadline: integer({ mode: "boolean" }).notNull().default(false),
    escalation_rule_id: text(),
    ai_run_id: text(),
  },
  (t) => [index("project_milestones_rfp_idx").on(t.rfp_id, t.planned_at)],
);

export const tasks = sqliteTable(
  "tasks",
  {
    task_id: uuid().primaryKey(),
    rfp_id: text().notNull().references(() => rfp_opportunities.rfp_id),
    milestone_id: text(),
    task_type: text().notNull(),
    title: text().notNull(),
    description: text().notNull().default(""),
    owner_id: text(),
    owner_role: text(),
    backup_owner_id: text(),
    start_at: dueTime().notNull(),
    due_at: dueTime().notNull(),
    completed_at: text(),
    status: text({ enum: E.TASK_STATUS }).notNull().default("not_started"),
    dependency_task_ids: json<string[]>().notNull().default([]),
    required_artifact_type: text(),
    support_tier_source: integer({ mode: "boolean" }).notNull().default(false),
    escalation_status: text({ enum: E.ESCALATION_STATUS }).notNull().default("none"),
    effort_hours_low: real(),
    effort_hours_high: real(),
    ai_run_id: text(),
  },
  (t) => [index("tasks_rfp_idx").on(t.rfp_id, t.due_at)],
);

export const content_items = sqliteTable(
  "content_items",
  {
    content_item_id: uuid().primaryKey(),
    /** The question or heading. Retrieval matches on this and the body. */
    title: text().notNull(),
    content_type: text({ enum: E.CONTENT_TYPE }).notNull(),
    /** The answer or article body. */
    content_text_or_reference: text().notNull(),
    /** sha256 of title + body. Used by retrieval snapshots and dedup. */
    content_hash: text().notNull(),
    trust_status: text({ enum: E.TRUST_STATUS }).notNull().default("imported_unreviewed"),
    line_of_business_tags: json<string[]>().notNull().default([]),
    domain_tags: json<string[]>().notNull().default([]),
    /** responsive_export | library_doc | kb_wiki | facts_registry */
    origin: text().notNull(),
    /** Row number, file path, or article id in the origin. */
    origin_ref: text(),
    /** Responsive usage count (the gold signal). */
    usage_count: integer(),
    last_used_at: text(),
    /** The Expert (D-554): who supplies the content or signs it off. Not the deal owner, not the writer. */
    owner_id: text(),
    /** D-554. The Writer: who keeps the entry current. Null until someone is named. */
    writer_id: text().references(() => people.person_id),
    approver_id: text(),
    last_reviewed_at: text(),
    next_review_due_at: dueTime(),
    review_cadence: text({ enum: E.REVIEW_CADENCE }),
    usage_conditions: text(),
    /** KB front matter: governance, proof_status, article_type, keywords. */
    metadata: json<Record<string, unknown>>().notNull().default({}),
    version: integer().notNull().default(1),
    created_at: now().notNull(),
  },
  (t) => [index("content_items_origin_idx").on(t.origin), index("content_items_hash_idx").on(t.content_hash)],
);

/**
 * D-202. Whether a shared (Other) library entry is company-neutral: true of whichever TSI company
 * bids, so a DebtNext or VetVantage bid may draft from it. One read per entry at its words' hash;
 * an entry whose words changed has no current read and stays out of those bids until it is read again.
 */
export const library_company_reads = sqliteTable("library_company_reads", {
  content_item_id: text().primaryKey().references(() => content_items.content_item_id),
  /** The entry's `content_hash` when it was read. */
  content_hash: text().notNull(),
  neutral: integer({ mode: "boolean" }).notNull(),
  /** `names_tsi`: the words name TSI, so no model read was needed. `jev`: Jev's read. */
  basis: text({ enum: ["names_tsi", "jev"] }).notNull(),
  /** Jev's probability that the entry holds for every TSI company. Null on a `names_tsi` read. */
  probability: real(),
  ai_run_id: text(),
  read_at: now().notNull(),
});

/**
 * Append-only history of a library item's words. `content_items` holds the current text;
 * each row here is one version of it, so an old retrieval snapshot's hash still resolves to
 * the text it froze. The first edit writes the imported text as the row it started from.
 */
export const content_item_versions = sqliteTable(
  "content_item_versions",
  {
    content_item_version_id: uuid().primaryKey(),
    content_item_id: text().notNull().references(() => content_items.content_item_id),
    version: integer().notNull(),
    title: text().notNull(),
    body: text().notNull(),
    content_hash: text().notNull(),
    /** A person, or `retrieve.import` for the text an import wrote. */
    actor_id: text().notNull(),
    via: text({ enum: E.CONTENT_VERSION_VIA }).notNull(),
    /** What changed and why, when the writer said. */
    note: text(),
    /** The review request or document import that carried the change. */
    related_object_id: text(),
    created_at: now().notNull(),
  },
  (t) => [uniqueIndex("content_item_versions_item_version_idx").on(t.content_item_id, t.version), index("content_item_versions_hash_idx").on(t.content_hash)],
);

/**
 * D-083. A meaning vector for a library entry (and, from D-084, for one passage of a long one).
 * `content_hash` is the hash of the text the vector was made from: a vector whose hash no longer
 * matches its entry is ignored and redone, never searched. One row per owner and model, so a change
 * of model re-embeds rather than mixing two models' vectors.
 */
export const content_embeddings = sqliteTable(
  "content_embeddings",
  {
    /** "item" (a whole entry) or "passage" (one passage of a long entry, owner_id "<entry>#<n>", D-082). */
    owner_type: text({ enum: ["item", "passage"] }).notNull(),
    owner_id: text().notNull(),
    content_item_id: text().notNull(),
    content_hash: text().notNull(),
    model: text().notNull(),
    dimensions: integer().notNull(),
    /** Float32 little-endian. */
    vector: blob({ mode: "buffer" }).notNull(),
    created_at: now().notNull(),
  },
  (t) => [primaryKey({ columns: [t.owner_type, t.owner_id, t.model] }), index("content_embeddings_item_idx").on(t.content_item_id)],
);

/** Append-only. Written when a human changes trust status (BR-013). */
export const verification_ledger = sqliteTable("verification_ledger", {
  ledger_id: uuid().primaryKey(),
  content_item_id: text().notNull().references(() => content_items.content_item_id),
  from_trust_status: text({ enum: E.TRUST_STATUS }).notNull(),
  to_trust_status: text({ enum: E.TRUST_STATUS }).notNull(),
  actor_id: text().notNull(),
  note: text(),
  at: now().notNull(),
}, (t) => [index("verification_ledger_item_idx").on(t.content_item_id, t.at)]);

/** Canonical-facts registry rows plus the demo overlay (D1, D3). */
export const facts_registry = sqliteTable("facts_registry", {
  fact_id: text().primaryKey(),
  label: text().notNull(),
  value_text: text().notNull(),
  /** Numeric form when the fact is a number, for the number check. */
  value_number: real(),
  unit: text(),
  /** e.g. registry | demo_overlay */
  source: text().notNull(),
  governance: text().notNull(),
  as_of: text(),
  note: text(),
  /**
   * D-213. The fields a person changed in the app (`label`, `unit`), each with who and when. The KB
   * import rewrites registry rows and keeps these as they are.
   */
  set_in_app: json<Record<string, { by: string; at: string }>>(),
});

/**
 * D-101. Who keeps each registry fact true, and when they last said it still is. Kept apart from
 * `facts_registry` because the import rewrites registry rows from the KB and must not wipe this.
 */
export const fact_stewardship = sqliteTable("fact_stewardship", {
  fact_id: text().primaryKey(),
  /** The Expert (D-554): who supplies the value or signs it off. Not the deal owner, not the writer. */
  owner_id: text().references(() => people.person_id),
  backup_id: text().references(() => people.person_id),
  /** D-554. The Writer: who keeps the fact current. Null until someone is named. */
  writer_id: text().references(() => people.person_id),
  /** Days between checks. A fact nobody has confirmed within this is due. Null: never checked again by date (D-576). */
  review_every_days: integer().default(365),
  /** D-640. The last day the value holds (a license's end date), YYYY-MM-DD. When set, the next check is this day, not the cycle's. */
  valid_through: text(),
  confirmed_at: text(),
  confirmed_by: text(),
  updated_at: now().notNull(),
});

/**
 * D-553. One fact per certification: the standard it is about and where TSI stands on it. The
 * certification check reads these; the fact's value is the sentence people read, written from them in
 * the same act (`facts/certification.ts`), so the two never say different things. Kept apart from
 * `facts_registry` like `fact_stewardship`, so the KB import cannot wipe it.
 */
export const fact_certifications = sqliteTable(
  "fact_certifications",
  {
    fact_id: text().notNull(),
    /** D-602. Which company this position is for: "TSI" (U.S.) or one that keeps its own set (TSI Canada). */
    company: text({ enum: E.ENTITY }).notNull().default("TSI"),
    /** The catalogue key (`governance/standards.ts`), e.g. "pci_dss". One fact per standard. */
    standard: text().notNull(),
    status: text({ enum: E.CERTIFICATION_STATUS }).notNull(),
    /** "4.0" for PCI DSS 4.0; null when no version is part of the claim. */
    version: text(),
    /** The day the report or certificate runs out, YYYY-MM-DD, when there is one. */
    valid_through: text(),
    updated_at: now().notNull(),
  },
  (t) => [primaryKey({ columns: [t.fact_id, t.company] }), uniqueIndex("fact_certifications_standard").on(t.standard, t.company)],
);

/**
 * D-637. A heading on Library › Facts the team makes ("Headcount", "DebtNext"), in its order. Kept apart from
 * `facts_registry` like `fact_stewardship`, so the KB import cannot wipe it; who made or changed it is on the record.
 */
export const fact_sections = sqliteTable(
  "fact_sections",
  {
    section_id: uuid().primaryKey(),
    name: text().notNull(),
    /** 1 is first, under Certifications. */
    position: integer().notNull(),
    created_at: now().notNull(),
  },
  (t) => [uniqueIndex("fact_sections_name").on(sql`${t.name} COLLATE NOCASE`)],
);

/** D-637. The section a fact sits in: at most one (the key), and a fact in none reads under Other facts. */
export const fact_section_facts = sqliteTable("fact_section_facts", {
  fact_id: text().primaryKey(),
  section_id: text()
    .notNull()
    .references(() => fact_sections.section_id),
  placed_at: now().notNull(),
});

/**
 * D-085. Which registry fact a library answer states, and whether it agrees. Written by the facts
 * check from the same reads it flags with (the number check and the certification check), for the
 * answer text of `content_hash`. When a fact changes, every answer linked to it is read again
 * against the new value, so the registry is the one place a fact is changed.
 */
export const fact_links = sqliteTable(
  "fact_links",
  {
    content_item_id: text().notNull(),
    fact_id: text().notNull(),
    /** The words that state it, e.g. "4,900 employees" or "HITRUST certified". */
    mention: text().notNull(),
    /** The sentence around it. */
    claim_text: text().notNull(),
    verdict: text({ enum: ["green", "amber", "red", "blocked"] }).notNull(),
    content_hash: text().notNull(),
    created_at: now().notNull(),
  },
  (t) => [primaryKey({ columns: [t.content_item_id, t.fact_id, t.mention] }), index("fact_links_fact_idx").on(t.fact_id)],
);

/**
 * Writer view W2, "Keep for this RFP" and "Add a scoped fact". A fact's value for one RFP or one
 * line of business, where it differs from the registry's. The number check reads an RFP's
 * answers against the RFP's value first, then its line of business's, then the registry's.
 * The registry row is never touched, so the KB import can't undo one.
 */
export const fact_values = sqliteTable(
  "fact_values",
  {
    fact_id: text().notNull(),
    scope: text({ enum: E.FACT_VALUE_SCOPE }).notNull(),
    /** The RFP's id, or the line of business. */
    scope_id: text().notNull(),
    value_text: text().notNull(),
    value_number: real(),
    /** Why it differs, e.g. "From an answer edit on WR Berkley RFP, 3.3". */
    reason: text(),
    set_by: text().notNull(),
    set_at: now().notNull(),
  },
  (t) => [primaryKey({ columns: [t.fact_id, t.scope, t.scope_id] })],
);

/**
 * Writer view W2, "Update the fact" by someone who doesn't keep it: a request to the fact's
 * steward, who applies it (a fact added in the app) or changes the KB (a registry fact).
 */
export const fact_requests = sqliteTable(
  "fact_requests",
  {
    request_id: uuid().primaryKey(),
    fact_id: text().notNull(),
    value_text: text().notNull(),
    reason: text(),
    rfp_id: text(),
    proposed_change_id: text(),
    requested_by: text().notNull(),
    requested_at: now().notNull(),
    status: text({ enum: E.FACT_REQUEST_STATUS }).notNull().default("open"),
    decided_by: text(),
    decided_at: text(),
    /** D-513. `question`: a fact read in sent bids, asked of a department. Null for a gate proposal or a change request. */
    origin: text({ enum: E.FACT_REQUEST_ORIGIN }),
    /** D-513. The fact's name for a question; `value_text` holds the suggested value. Null on other requests. */
    label: text(),
    /** D-513. The department a question is for. Routing only: anyone who edits may answer it (D-536). */
    department_id: text().references(() => departments.department_id),
  },
  (t) => [index("fact_requests_open_idx").on(t.status, t.fact_id), index("fact_requests_origin_idx").on(t.origin, t.status)],
);

export type GovernanceFlag = {
  kind: "number_check" | "d3_certification" | "trust_status" | "promise_expansion" | "citation_check" | "restricted_source";
  verdict: "green" | "amber" | "red" | "blocked";
  claim_text: string;
  detail: string;
  fact_id?: string;
  source_id?: string;
  probability?: number;
  calibrated?: boolean;
  /** D-547: a number check read against TSI's value for this company, which keeps no value of its own for the fact. */
  borrowed_for?: string;
};

export const response_items = sqliteTable(
  "response_items",
  {
    response_item_id: uuid().primaryKey(),
    rfp_id: text().notNull().references(() => rfp_opportunities.rfp_id),
    requirement_id: text().notNull().references(() => requirements.requirement_id),
    version: integer().notNull().default(1),
    response_text: text().notNull(),
    /**
     * D-563: the row's other cells in the buyer's spreadsheet (`requirements.answer_slot.fields`), each value by its cell
     * ("C4"). One list per version, so approval, history and Undo cover them as they cover the words. Null on a plain answer.
     */
    fields: json<Record<string, string>>(),
    status: text({ enum: E.RESPONSE_ITEM_STATUS }).notNull().default("drafted"),
    source_content_item_ids: json<string[]>().notNull().default([]),
    source_reference_ids: json<string[]>().notNull().default([]),
    claims: json<Array<{ claim_text: string; source_ids: string[]; support_class: string }>>().notNull().default([]),
    confidence_profile: json<{
      source_support: number;
      requirement_coverage: number;
      freshness: number;
      promise_risk: number;
      overall: number;
    }>(),
    unsupported_inferences: json<string[]>().notNull().default([]),
    required_domain_reviews: json<string[]>().notNull().default([]),
    governance_flags: json<GovernanceFlag[]>().notNull().default([]),
    /** Judge review-triage score, 1–5. Null until scored. */
    risk_score: real(),
    retrieval_snapshot_id: text(),
    ai_run_id: text(),
    edited_by: text(),
    edited_at: text(),
    owner_approved_by: text(),
    owner_approved_at: text(),
    final_approved_at: text(),
    change_history: json<Array<{ at: string; actor_id: string; action: string; from_version?: number }>>()
      .notNull()
      .default([]),
    created_at: now().notNull(),
  },
  (t) => [
    index("response_items_rfp_idx").on(t.rfp_id),
    index("response_items_req_idx").on(t.requirement_id),
    // One row per version of an answer. Two saves racing for the same number can't both land.
    uniqueIndex("response_items_req_version_idx").on(t.requirement_id, t.version),
  ],
);

/** Nothing sends. This is the draft, the approval record, and the tracked status (plan §5b rule 7). */
export const sme_questions = sqliteTable(
  "sme_questions",
  {
    sme_question_id: uuid().primaryKey(),
    rfp_id: text().notNull().references(() => rfp_opportunities.rfp_id),
    requirement_id: text(),
    response_item_id: text(),
    domain: text().notNull(),
    sme_person_id: text().references(() => people.person_id),
    subject: text().notNull(),
    body: text().notNull(),
    status: text({ enum: E.SME_QUESTION_STATUS }).notNull().default("draft"),
    dispatch_approved_by: text(),
    dispatch_approved_at: text(),
    due_at: dueTime(),
    answered_at: text(),
    answer_text: text(),
    ai_run_id: text(),
    created_at: now().notNull(),
    /** D-270: the document sent to an expert whole that this question is one item of; null for a question asked on its own. */
    expert_document_id: text(),
    /** D-271: on a gate question, the expert's own verdict; the gate clears only when every expert asked says meets. */
    verdict: text({ enum: E.SME_VERDICT }),
    verdict_at: text(),
    /** D-402: on a "We meet this", the choice the expert named for each one-choice gate the question covers ({gate row id: chosen row id}). */
    gate_choices: json<Record<string, string>>(),
  },
  (t) => [index("sme_questions_rfp_idx").on(t.rfp_id), index("sme_questions_requirement_idx").on(t.requirement_id)],
);

/**
 * D-337. A file an expert sent, on their link or by email to a writer, and Signet's reading of it
 * against that expert's open questions on one RFP. The reading is Signet's, never the expert's words:
 * nothing here records an answer (only sending does, through `recordAnswer`). The file is kept under
 * a generated name in the RFP's uploads folder, so backups and an RFP's delete take it with the rest.
 */
export const expert_file_reads = sqliteTable(
  "expert_file_reads",
  {
    expert_file_read_id: uuid().primaryKey(),
    rfp_id: text().notNull().references(() => rfp_opportunities.rfp_id),
    sme_person_id: text().references(() => people.person_id),
    /** As the sender named it, shown back to people only. Never a path. */
    file_name: text().notNull(),
    /** Relative to the app root, under a generated name. */
    file_path: text().notNull(),
    checksum: text().notNull(),
    mime_type: text(),
    uploaded_via: text({ enum: E.EXPERT_FILE_VIA }).notNull(),
    /** The expert's person_id on a link; the writer's first.last. */
    uploaded_by: text().notNull(),
    uploaded_at: now().notNull(),
    status: text({ enum: E.EXPERT_FILE_READ_STATUS }).notNull().default("reading"),
    failure: text({ enum: E.EXPERT_FILE_FAILURE }),
    /** One per question read against, in the order asked. Quotes are the file's own words, checked against its text. */
    // D-337b1: `typed` is what the person typed with the send, kept as typed so a page never re-parses the recorded reply.
    results: json<Array<{ sme_question_id: string; answered: boolean; answer: string | null; quotes: Array<{ text: string; page: number | null; file_name?: string }>; typed?: string }>>(),
    ai_run_id: text(),
    /** When the expert sent it as their reply, or a writer recorded it. */
    sent_at: text(),
  },
  (t) => [index("expert_file_reads_rfp_idx").on(t.rfp_id, t.uploaded_at)],
);

/**
 * D-338. Short statements an expert checks with Yes, No or Change, made from the draft answer of an
 * expert question (AI-TASK-043) or written by a writer. `source` is the draft's own words the
 * statement came from; never shown to the expert. Removed statements stay, with `removed_at`.
 */
export const expert_statements = sqliteTable(
  "expert_statements",
  {
    statement_id: uuid().primaryKey(),
    rfp_id: text().notNull().references(() => rfp_opportunities.rfp_id),
    sme_question_id: text().notNull().references(() => sme_questions.sme_question_id),
    position: integer().notNull(),
    text: text().notNull(),
    source: text(),
    /** first.last of the writer who set it; `ai_run_id` when Signet made it. */
    set_by: text().notNull(),
    ai_run_id: text(),
    /** True once a writer changed Signet's words. */
    edited: integer({ mode: "boolean" }).notNull().default(false),
    created_at: now().notNull(),
    removed_at: text(),
  },
  (t) => [index("expert_statements_question_idx").on(t.sme_question_id, t.position)],
);

/**
 * D-338. Append-only: one row per answer to a statement, by the person who gave it. Today that is the
 * expert the question is to; the shape allows answers from more people later (who prepared, who signed).
 */
export const expert_statement_answers = sqliteTable(
  "expert_statement_answers",
  {
    answer_id: uuid().primaryKey(),
    statement_id: text()
      .notNull()
      .references(() => expert_statements.statement_id, { onDelete: "cascade" }),
    answer: text({ enum: E.EXPERT_STATEMENT_ANSWER }).notNull(),
    /** What is right, on a Change. */
    correction: text(),
    person_id: text().notNull().references(() => people.person_id),
    review_id: text(),
    answered_at: now().notNull(),
  },
  (t) => [index("expert_statement_answers_statement_idx").on(t.statement_id)],
);

/**
 * D-116. Sentence-check pairs a person labels in Settings › System: a sentence
 * of a drafted answer and the passage the check reads it against. Sampled from the app's own
 * drafts; `shown` is what the check read then, kept only to spread the sample and never shown to
 * the labeler. `label` is supports, says_nothing, contradicts or skip; null until labeled.
 */
export const judge_labels = sqliteTable("judge_labels", {
  pair_id: text().primaryKey(),
  claim: text().notNull(),
  passage: text().notNull(),
  source: text().notNull(),
  shown: text(),
  label: text(),
  note: text(),
  labeled_by: text(),
  labeled_at: text(),
  sampled_at: now().notNull(),
});

/**
 * Reads sampled from live Jev calls, one per policy line they would move, for a
 * person to answer blind (Settings › System › Label reads). Each label says whether the app should
 * have acted, so every judged line can be measured on TSI's own cases, not only the citation line.
 */
export const jev_cases = sqliteTable(
  "jev_cases",
  {
    case_id: text().primaryKey(),
    /** `lineKey` of the policy line, e.g. "drafting.binding_accept". */
    line: text().notNull(),
    feature: text().notNull(),
    /** What the person answers: the Jev question itself, or the option it chose put as a question. */
    question: text().notNull(),
    /** The state Jev read, each text clipped. */
    state: json<Record<string, unknown>>().notNull(),
    /** Jev's probability the line compares. Never shown to the person labelling. */
    probability: real().notNull(),
    jev_model: text(),
    rfp_id: text(),
    /** "yes", "no" or "skip"; null until labelled. */
    label: text(),
    labeled_by: text(),
    labeled_at: text(),
    sampled_at: now().notNull(),
  },
  (t) => [index("jev_cases_line_idx").on(t.line, t.label)],
);

/**
 * D-102. Questions to the buyer, before the questions deadline, and what came back. Nothing
 * sends: a person sends them (portal or email) and marks them sent. The answer arrives in an
 * addendum or an email and a person records it, with the file it came in when there is one.
 */
export const buyer_questions = sqliteTable(
  "buyer_questions",
  {
    buyer_question_id: uuid().primaryKey(),
    rfp_id: text().notNull().references(() => rfp_opportunities.rfp_id),
    /** The question it is about, when it is about one. */
    requirement_id: text(),
    question_text: text().notNull(),
    status: text({ enum: E.BUYER_QUESTION_STATUS }).notNull().default("draft"),
    asked_by: text().notNull(),
    created_at: now().notNull(),
    sent_by: text(),
    sent_at: text(),
    answer_text: text(),
    /** The addendum it came in, when it came in one. */
    answer_package_item_id: text(),
    answered_by: text(),
    answered_at: text(),
    updated_at: now().notNull(),
  },
  (t) => [index("buyer_questions_rfp_idx").on(t.rfp_id), index("buyer_questions_req_idx").on(t.requirement_id)],
);

/**
 * D-018: a review link is the credential until Entra. One row per request: the token is
 * stored only as a sha256 hash, the link opens one target at one version, and the named
 * reviewer is the actor on every act taken through it. The disposition lands on the same
 * row; the workflow event carries it too.
 */
export const review_requests = sqliteTable(
  "review_requests",
  {
    review_id: uuid().primaryKey(),
    token_hash: text().notNull().unique(),
    target_type: text({ enum: E.REVIEW_LINK_TARGET_TYPE }).notNull(),
    target_id: text().notNull(),
    rfp_id: text(),
    /** The answer version and frozen set the reviewer is asked about; a later version invalidates the ask. */
    version: integer(),
    retrieval_snapshot_id: text(),
    sme_question_id: text(),
    /** "What we need from you", in sentences. */
    requested_action: text(),
    reviewer_person_id: text().notNull().references(() => people.person_id),
    requested_by: text().notNull(),
    due_at: dueTime(),
    expires_at: text().notNull(),
    status: text({ enum: E.REVIEW_REQUEST_STATUS }).notNull().default("open"),
    created_at: now().notNull(),
    completed_at: text(),
    action: text({ enum: E.REVIEW_LINK_RESULT }),
    reason: text(),
    conditions: text(),
    edited_text: text(),
    requested_domain: text(),
    /** The version an "edit and approve" wrote. */
    result_response_item_id: text(),
    revoked_by: text(),
    revoked_at: text(),
  },
  (t) => [index("review_requests_target_idx").on(t.target_type, t.target_id), index("review_requests_rfp_idx").on(t.rfp_id)],
);

/**
 * D-212. An expert's one link on one RFP: every question and answer review routed to that person
 * on the RFP lists on it, however many are routed later. The token is stored only as a hash, like a
 * review link's. The questions themselves stay `review_requests` rows (their own history, due dates
 * and answers); the desk is the credential that opens them. A link replaced or withdrawn is `revoked`.
 */
export const expert_desks = sqliteTable(
  "expert_desks",
  {
    desk_id: uuid().primaryKey(),
    token_hash: text().notNull().unique(),
    rfp_id: text().notNull(),
    person_id: text().notNull().references(() => people.person_id),
    created_by: text().notNull(),
    created_at: now().notNull(),
    /** Moves on each time something is routed to the person, so the link stays good while work arrives. */
    expires_at: text().notNull(),
    status: text({ enum: ["open", "revoked"] }).notNull().default("open"),
    revoked_by: text(),
    revoked_at: text(),
  },
  (t) => [index("expert_desks_rfp_person_idx").on(t.rfp_id, t.person_id)],
);

/**
 * D-273. An expert's one link across every RFP: everything routed to that person on any RFP lists on
 * it, grouped by RFP. It opens exactly what `expert_desks` would, for every RFP at once; each RFP's
 * desk stays as that RFP's record, and desk links made before this keep working. The token is stored
 * only as a hash and shown once. A link replaced or stopped is `revoked`.
 */
export const expert_pages = sqliteTable(
  "expert_pages",
  {
    page_id: uuid().primaryKey(),
    token_hash: text().notNull().unique(),
    person_id: text().notNull().references(() => people.person_id),
    created_by: text().notNull(),
    created_at: now().notNull(),
    /** Moves on each time something is routed to the person, on any RFP. */
    expires_at: text().notNull(),
    status: text({ enum: ["open", "revoked"] }).notNull().default("open"),
    revoked_by: text(),
    revoked_at: text(),
    /**
     * D-341. The link, sealed under SECRETS_KEY for this row (`expert_pages.token:<page_id>`), so a writer
     * or super admin can copy it again from People. Null when the key was not set as the link was made,
     * and for every link made before; `token_hash` stays the only way a link is looked up.
     */
    token_sealed: text(),
    /** D-341. The last time the link was opened, a date to show on People; opening changes nothing else. */
    last_opened_at: text(),
  },
  (t) => [index("expert_pages_person_idx").on(t.person_id, t.status)],
);

/**
 * D-270. A file, or a section of one, sent whole to one expert: its questions and gates go to them
 * as expert questions (`sme_questions.expert_document_id`), each still its own item on the person's
 * one link for the RFP (D-212), and the link shows them together in the document's order. A file not
 * read for requirements goes as one gate row the sender adds, with the file to open beside it.
 */
export const expert_documents = sqliteTable(
  "expert_documents",
  {
    expert_document_id: uuid().primaryKey(),
    rfp_id: text().notNull(),
    person_id: text().notNull().references(() => people.person_id),
    /** The file the expert can open from the link; null for a section with no single file. */
    package_item_id: text(),
    /** The heading whose section was sent; null when the whole file was. */
    heading_requirement_id: text(),
    title: text().notNull(),
    mode: text({ enum: ["items", "whole_file"] }).notNull(),
    /**
     * What this person is asked. answer_and_confirm: the range's questions to answer and its gates to
     * confirm, row by row. complete_form (D-412): one form to fill in and send back, its pages to download. confirm_only: one "can TSI meet everything in this section?" for the whole
     * range, with the rows shown for context; their answer counts on every gate inside it (D-271).
     * Several people can hold the same file or section, one row each.
     */
    ask_kind: text({ enum: E.EXPERT_ASK_KIND }).notNull().default("answer_and_confirm"),
    /** D-412: for complete_form, the form on Forms and exhibits the person fills in and sends back. */
    required_artifact_id: text(),
    /**
     * D-399: for confirm_only, the gate rows the range held when it was sent. The person's one answer counts on
     * these only, so a gate added under the heading later is never passed under their name. Null on a send made
     * before this, which counts on the range as it is read now.
     */
    covered_requirement_ids: json<string[]>(),
    created_by: text().notNull(),
    created_at: now().notNull(),
    /** When the expert said they were done, and anything they added for the sender; answers can still change after. */
    finished_at: text(),
    finished_note: text(),
    /** When the sender closed the review: the expert's page turns read only. */
    closed_at: text(),
    closed_by: text(),
  },
  (t) => [index("expert_documents_rfp_person_idx").on(t.rfp_id, t.person_id)],
);

/**
 * An edited Word document brought back in. Each answer or library entry in an exported
 * document carries its id and version in a content control tag; the upload reads them back
 * and proposes one change per edited item. Nothing changes until a person accepts it.
 */
/** D-505: what an Excel working copy brought back, beside the changes it proposed. */
export interface ExcelBackCounts {
  /** Answer cells cleared in Excel: listed, not proposed, since an answer cannot be empty. */
  cleared: number;
  /** Formula, date and number cells in an answer's place: listed, never proposed. */
  not_text: number;
  /** Rows the copy could not match to a question: listed, not guessed. */
  unmatched: number;
  /** Cells that changed outside Signet's answer cells; they will not be in the final file. */
  outside: number;
  /** Short Yes or No cells that no longer agree with their answer. */
  short_disagrees: number;
  /** Comments added in Excel; read in the kept file, never brought back. */
  comments: number;
  /** Edited answers whose words were already proposed (a file brought back twice): listed with that proposal, not proposed again. Absent on files brought back before it was counted. */
  brought_before?: number;
  too_different?: true;
  /** Each listed cell, by place only: the words outside the answers stay in the kept file. A cell brought back before names the proposal its words already made. */
  items: Array<{ kind: "cleared" | "not_text" | "unmatched" | "outside" | "short_disagrees" | "comment" | "brought_before" | "mark_unreadable" | "mark_cleared"; sheet: string; cell: string; requirement_id?: string; proposed_change_id?: string }>;
  /**
   * D-593: marks a person changed in the copy, each offered for a person to use: the mark in the file, the mark the copy
   * carried (`base`) and the row's mark when the file came back (`now`; it differs from `base` when someone chose one in Signet since).
   */
  marks?: Array<{ requirement_id: string; sheet: string; cell: string; mark: "partial" | "fully" | "no"; base: "partial" | "fully" | "no" | null; now: "partial" | "fully" | "no" | null }>;
}

export const document_imports = sqliteTable(
  "document_imports",
  {
    document_import_id: uuid().primaryKey(),
    /** Null for a library-only document. */
    rfp_id: text(),
    file_name: text().notNull(),
    /** Where the uploaded file is kept, relative to the app root. */
    file_path: text().notNull(),
    checksum: text().notNull(),
    uploaded_by: text().notNull(),
    uploaded_at: now().notNull(),
    /** Items found, unchanged, changed, and tags the app no longer knows. */
    /** D-204: `comments` counts what the file's comments did to the threads (comments/word.ts). */
    /** D-277: `lines`, the branded proposal's own lines in the file (the summary, the letter's); `found` counts answers or entries. */
    summary: json<{ found: number; lines?: number; unchanged: number; changed: number; unknown: number; comments?: { replies: number; added: number; edited: number; resolved: number; kept_open: number }; excel?: ExcelBackCounts }>().notNull(),
    /** D-505: what kind of copy came back: a Word copy, or an Excel working copy of one of the buyer's workbooks. */
    kind: text({ enum: E.DOCUMENT_IMPORT_KIND }).notNull().default("word"),
    /** D-505: for an Excel copy, the buyer's workbook it is a copy of. */
    package_item_id: text().references(() => package_items.package_item_id),
  },
  (t) => [index("document_imports_rfp_idx").on(t.rfp_id, t.uploaded_at)],
);

/** Retired by proposed_changes (D-178): 0029 copied its rows there and nothing writes it now. */
export const document_import_changes = sqliteTable(
  "document_import_changes",
  {
    document_import_change_id: uuid().primaryKey(),
    document_import_id: text().notNull().references(() => document_imports.document_import_id),
    target_type: text({ enum: E.REVIEW_TARGET_TYPE }).notNull(),
    /** response_item: the requirement_id. content_item: the content_item_id. */
    target_id: text().notNull(),
    /** The version the document was exported from, and its text. */
    base_version: integer().notNull(),
    base_text: text().notNull(),
    /** The latest version in the app when the file came back. Above base_version means both sides changed. */
    current_version: integer().notNull(),
    uploaded_text: text().notNull(),
    /** Authors of Word tracked changes inside this item, when the reviewer tracked them. */
    authors: json<string[]>().notNull().default([]),
    decision: text({ enum: E.DOCUMENT_CHANGE_DECISION }).notNull().default("pending"),
    decided_by: text(),
    decided_at: text(),
    /** The version accepting it wrote. */
    result_version: integer(),
    note: text(),
  },
  (t) => [index("document_import_changes_import_idx").on(t.document_import_id)],
);

/** D-178: the trail a model-drafted proposal brings with it (proposed_changes.provenance). */
export interface ProposalProvenance {
  retrieval_snapshot_id: string | null;
  source_content_item_ids: string[];
  /** The source_references rows to write when it is accepted. */
  sources: Array<{ source_object_type: "content_item" | "sme_question" | "writer_word"; source_object_id: string; locator_value: string; checksum: string | null }>;
  claims: Array<{ claim_text: string; source_ids: string[]; support_class: string }>;
  unsupported_inferences: string[];
  /** Proposed in an Ask conversation that had read text from outside TSI, so the review says so. */
  marked?: true;
}

/**
 * D-178. One change waiting on a person, whatever proposed it: a Word copy back (batch = the
 * upload), the drafting notes, the consistency pass or chat. Accepting writes the next version
 * from `edited_text` when the person changed the proposal, else `proposed_text`. Supersedes
 * document_import_changes, whose rows 0029 copies here.
 *
 * A row can instead hold an act, a typed change, minted as a card by
 * `lib/actions/cards.ts`. Its target_type is `action`, its target_id the act's name, its
 * proposed_text what pressing does, and `action` names the definition a press runs.
 */
export const proposed_changes = sqliteTable(
  "proposed_changes",
  {
    proposed_change_id: uuid().primaryKey(),
    rfp_id: text().references(() => rfp_opportunities.rfp_id),
    source: text({ enum: E.PROPOSED_CHANGE_SOURCE }).notNull(),
    /** The changes proposed together: a document_import_id for Word, else a uuid per run. */
    batch_id: text().notNull(),
    target_type: text({ enum: E.PROPOSED_CHANGE_TARGET }).notNull(),
    /** response_item: the requirement_id. content_item: the content_item_id. action: the act's name. proposal_field: `<rfp_id>:<field>` (D-277). */
    target_id: text().notNull(),
    /** The version the proposal was made from, and its text. */
    base_version: integer().notNull(),
    base_text: text().notNull(),
    /** The latest version when it was proposed. Above base_version means both sides changed. */
    current_version: integer().notNull(),
    proposed_text: text().notNull(),
    /** The person's own edit of the proposal, in the preview before accepting. */
    edited_text: text(),
    /** Why it is proposed, in a sentence: the note it follows, the inconsistency it fixes. */
    reason: text(),
    /** Authors of Word tracked changes inside this item. */
    authors: json<string[]>().notNull().default([]),
    decision: text({ enum: E.DOCUMENT_CHANGE_DECISION }).notNull().default("pending"),
    decided_by: text(),
    decided_at: text(),
    result_version: integer(),
    note: text(),
    /** The model run that proposed it (notes, consistency). Accepting carries it onto the new version. */
    ai_run_id: text(),
    /**
     * What the drafter's own version would have carried: its frozen set, the sources it cited and the
     * claims they back. Accepting writes them onto the new version, so a proposed answer keeps its trail.
     */
    provenance: json<ProposalProvenance>(),
    /** A typed change: the definition a press runs, and the input it was minted with. Null on a text change. */
    action: text(),
    action_input: json<Record<string, unknown>>(),
    /** What the card showed: one sentence, and the before and after in the act's own shape. */
    preview: json<{ says: string; shows: unknown; from?: string; quotes?: unknown[]; source?: string | null }>(),
    /** Each record the preview read ("table:id") at the version it read; a press refuses when one has moved. */
    versions_read: json<Record<string, number | string>>(),
    /** sha256 of the card as minted. A row that no longer matches it is a stale card, so nothing but mintCard makes a card a press can run. */
    seal: text(),
    created_by: text().notNull(),
    created_at: now().notNull(),
  },
  (t) => [
    index("proposed_changes_batch_idx").on(t.batch_id),
    index("proposed_changes_target_idx").on(t.target_id, t.decision),
    // D-654: what waits on an RFP, and what waits in a person's Ask on every page.
    index("proposed_changes_rfp_idx").on(t.rfp_id, t.source, t.decision),
    index("proposed_changes_waiting_idx").on(t.created_by, t.source, t.decision, t.batch_id),
  ],
);

export const submission_authorizations = sqliteTable("submission_authorizations", {
  submission_authorization_id: uuid().primaryKey(),
  rfp_id: text().notNull().references(() => rfp_opportunities.rfp_id),
  package_version: text().notNull(),
  package_checksum: text().notNull(),
  submission_method: text({ enum: E.SUBMISSION_METHOD }).notNull(),
  authorized_by: text().notNull(),
  authorized_at: now().notNull(),
  conditions: json<string[]>().notNull().default([]),
  status: text({ enum: E.SUBMISSION_AUTH_STATUS }).notNull().default("authorized"),
});

export const submission_receipts = sqliteTable("submission_receipts", {
  submission_receipt_id: uuid().primaryKey(),
  rfp_id: text().notNull().references(() => rfp_opportunities.rfp_id),
  submitted_at: text().notNull(),
  submission_method: text({ enum: E.SUBMISSION_METHOD }).notNull(),
  submitted_by: text().notNull(),
  confirmation_type: text({ enum: E.CONFIRMATION_TYPE }).notNull(),
  confirmation_identifier: text(),
  evidence_references: json<string[]>().notNull().default([]),
  /**
   * The answers that went out: each requirement's latest approved version when the receipt
   * was recorded, which is what the Word export ships. "Start from last time" reuses these.
   * Empty on receipts recorded before it was kept (migration shipped_response_items).
   */
  shipped_response_item_ids: json<string[]>().notNull().default([]),
  delivery_status: text({ enum: E.DELIVERY_STATUS }).notNull().default("unknown"),
  owner_notified_at: text(),
  zoho_updated_at: text(),
  /** D-572: a receipt taken back reads as never recorded (`lib/export/receipts.ts`); the row and its events stay. */
  withdrawn_at: text(),
  withdrawn_by: text(),
});

export const outcome_records = sqliteTable("outcome_records", {
  outcome_record_id: uuid().primaryKey(),
  rfp_id: text().notNull().references(() => rfp_opportunities.rfp_id),
  deal_status: text(),
  rfp_disposition: text(),
  reconciliation_status: text({ enum: E.RECONCILIATION_STATUS }).notNull().default("pending_confirmation"),
  final_outcome: text({ enum: E.FINAL_OUTCOME }),
  outcome_reason: text(),
  confirmed_by: text(),
  confirmed_at: text(),
  client_feedback: text(),
});

/**
 * The CRM's RFP record an RFP came from, as last imported (Settings › CRM).
 * The CRM keeps fields the app has no column for (its own number, status, submission date,
 * pass reason, TCV); the pipeline view reads them here. One row per CRM record id.
 * D-135: stored names keep "zoho" (this table, `zoho_*` columns on rfp_opportunities); the
 * app says "CRM" everywhere a person reads it. Renaming storage would rewrite live rows.
 */
export const zoho_rfp_records = sqliteTable(
  "zoho_rfp_records",
  {
    zoho_record_id: text().primaryKey(),
    rfp_id: text().notNull().references(() => rfp_opportunities.rfp_id),
    zoho_number: text(),
    status: text(),
    disposition: text(),
    reason_for_pass: text(),
    submission_date: text(),
    tcv_usd: real(),
    analyst: text(),
    proposal_lead: text(),
    /** The whole row, header -> cell text, so nothing the CRM said is lost. */
    row: json<Record<string, string>>().notNull().default({}),
    zoho_modified_at: text(),
    imported_at: now().notNull(),
  },
  (t) => [index("zoho_rfp_records_rfp_idx").on(t.rfp_id)],
);

/** Post-mortem notes, one row per debrief (a later debrief adds a row; the latest one is read). */
export const debriefs = sqliteTable(
  "debriefs",
  {
    debrief_id: uuid().primaryKey(),
    rfp_id: text().notNull().references(() => rfp_opportunities.rfp_id),
    outcome_record_id: text().references(() => outcome_records.outcome_record_id),
    what_worked: text(),
    what_to_change: text(),
    /** Who won, when TSI didn't and the client said. */
    awarded_to: text(),
    /**
     * D-194 3c. What the award was, as the notice or tabulation words it: text now, numbers once
     * there are enough records to see the shapes. The price or fee carries its unit in words
     * ("18% contingency", "$4.10 per account").
     */
    award_value: text(),
    award_price: text(),
    award_bidders: integer(),
    /** The `outcome.notes_read` event the award details were filled from, or null when typed. */
    award_source_event_id: text(),
    recorded_by: text().notNull(),
    recorded_at: now().notNull(),
  },
  (t) => [index("debriefs_rfp_idx").on(t.rfp_id)],
);

/** Post-mortem mark per answer. The latest row per (rfp, requirement) wins. */
export const answer_outcome_marks = sqliteTable(
  "answer_outcome_marks",
  {
    mark_id: uuid().primaryKey(),
    rfp_id: text().notNull().references(() => rfp_opportunities.rfp_id),
    requirement_id: text().notNull().references(() => requirements.requirement_id),
    response_item_id: text().notNull().references(() => response_items.response_item_id),
    mark: text({ enum: E.ANSWER_OUTCOME_MARK }).notNull(),
    note: text(),
    marked_by: text().notNull(),
    marked_at: now().notNull(),
  },
  (t) => [index("answer_outcome_marks_rfp_idx").on(t.rfp_id, t.requirement_id)],
);

/**
 * D-152. What TSI actually sent: one row per question (or section) of a shipped proposal read by the
 * library intake gate (`retrieve/import/proposals.ts`). Kept beside the bid, never as Library content.
 * It is the evidence an entry earns ("sent in 6 bids, 2 won") and the history "everything we told a
 * buyer" reads. `rfp_id` is the CRM's record of the bid once matched; `content_item_id` is the Library
 * entry it matches, with how (`match`). Pricing is never read in.
 */
export const shipped_answers = sqliteTable(
  "shipped_answers",
  {
    shipped_answer_id: uuid().primaryKey(),
    rfp_id: text().references(() => rfp_opportunities.rfp_id),
    /** The bid's folder in the download it came from, e.g. "Healthcare 1/Denver Health". */
    bid_key: text().notNull(),
    buyer: text().notNull(),
    entity: text({ enum: E.ENTITY }),
    line_of_business: text({ enum: E.LINE_OF_BUSINESS }),
    /** When TSI sent it (YYYY-MM-DD): the bid's submission date, or its files' last save when that is all there is. */
    shipped_on: text().notNull(),
    kind: text({ enum: ["question", "section"] }).notNull(),
    question: text().notNull(),
    section: text().notNull().default(""),
    answer_text: text().notNull(),
    /** Hash of the question and answer together, so one answer given to two questions is two rows. */
    piece_hash: text().notNull(),
    source_file: text().notNull(),
    ordinal: integer().notNull(),
    content_item_id: text().references(() => content_items.content_item_id),
    /** same: the entry's words; newer / older: a rewording, sent after or before the entry's true-as-of date; new: no entry. */
    match: text({ enum: ["same", "newer", "older", "new"] }),
    match_score: real(),
    imported_at: now().notNull(),
  },
  (t) => [
    uniqueIndex("shipped_answers_piece_idx").on(t.bid_key, t.kind, t.piece_hash),
    index("shipped_answers_item_idx").on(t.content_item_id),
    index("shipped_answers_rfp_idx").on(t.rfp_id),
  ],
);

/** Append-only (plan §5b rule 6). Never update or delete a row. */
export const workflow_events = sqliteTable(
  "workflow_events",
  {
    sequence: integer().primaryKey({ autoIncrement: true }),
    event_id: uuid().notNull().unique(),
    correlation_id: text().notNull(),
    rfp_id: text(),
    intake_event_id: text(),
    event_type: text({ enum: E.WORKFLOW_EVENT_TYPES }).notNull(),
    previous_state: text(),
    new_state: text(),
    actor_type: text({ enum: E.ACTOR_TYPE }).notNull(),
    actor_id: text().notNull(),
    event_at: now().notNull(),
    reason: text(),
    related_object_type: text(),
    related_object_id: text(),
    metadata: json<Record<string, unknown>>().notNull().default({}),
    // Tamper evidence: each row's sha256 over the one before it and its own fields
    // (src/lib/domain/event-chain.ts). Null only on rows from before the chain, until the open fills them.
    prev_hash: text(),
    hash: text(),
  },
  (t) => [
    index("workflow_events_rfp_idx").on(t.rfp_id, t.sequence),
    // About 40 queries filter events by type and object, by actor, by intake event or by run.
    index("workflow_events_type_object_idx").on(t.event_type, t.related_object_id),
    index("workflow_events_actor_idx").on(t.actor_id, t.event_at),
    index("workflow_events_intake_idx").on(t.intake_event_id, t.event_type),
    index("workflow_events_correlation_idx").on(t.correlation_id),
  ],
);

/**
 * The app.declared_change flag. Triggers refuse UPDATE and DELETE on workflow_events
 * (drizzle/0040) unless a row is here. The paths that may change the record, the D-145 RFP delete,
 * a person's erasure and the demo reset, hold a row inside their own transaction, so no
 * other writer ever sees it, and each lists what it changed on its own event
 * (src/lib/domain/event-chain.ts declaredChange).
 */
export const declared_change = sqliteTable("declared_change", {
  reason: text().primaryKey(),
  set_at: now().notNull(),
});

/**
 * D-655: how often the record under one RFP, or under the whole team, has changed. Triggers write it
 * (drizzle/0132, 0133) and nothing else may; `revisions.ts` reads it and names the tables that move it.
 */
export const record_revisions = sqliteTable("record_revisions", {
  /** An rfp_id, "team", or "outline:" and an rfp_id (D-656). */
  scope: text().primaryKey(),
  revision: integer().notNull(),
});

export const jobs = sqliteTable(
  "jobs",
  {
    job_id: uuid().primaryKey(),
    kind: text().notNull(),
    rfp_id: text(),
    correlation_id: text().notNull(),
    payload: json<Record<string, unknown>>().notNull().default({}),
    status: text({ enum: E.JOB_STATUS }).notNull().default("queued"),
    progress: real().notNull().default(0),
    progress_message: text(),
    result: json<unknown>(),
    error: text(),
    created_at: now().notNull(),
    started_at: text(),
    finished_at: text(),
    // The durable queue. How many times a worker has started it, the earliest it may
    // start again (a retry's backoff), and the last time a live worker vouched for it.
    attempts: integer().notNull().default(0),
    run_after: text(),
    heartbeat_at: text(),
    // When the queue claimed it. Empty on a row a caller opened and runs itself (`startJob`):
    // those count toward their kind's limit, not toward the queue's own places.
    claimed_at: text(),
  },
  // D-555: the rail's change stamp reads max(finished_at) on every page and poll.
  (t) => [index("jobs_status_idx").on(t.status, t.created_at), index("jobs_rfp_kind_idx").on(t.rfp_id, t.kind), index("jobs_finished_idx").on(t.finished_at)],
);

/**
 * A tool call's result, by its idempotency key (the turn and the call
 * number), so a Retry or an agent's resend gets the first result back instead of writing twice.
 */
export const action_calls = sqliteTable("action_calls", {
  idempotency_key: text().primaryKey(),
  action: text().notNull(),
  actor_id: text().notNull(),
  correlation_id: text().notNull(),
  result: json<unknown>(),
  created_at: now().notNull(),
});

/** Key-value settings: provider per tier, model ids, price table. Keys never store secrets. */
export const settings = sqliteTable("settings", {
  key: text().primaryKey(),
  value: json<unknown>().notNull(),
  updated_at: now().notNull(),
});

/**
 * D-079. A key an agent uses to reach /api/mcp. Only the sha256 of the key is kept, like review
 * links; the key itself is shown once. Each key acts for one named person, within its lanes and
 * its daily cap, until it expires or is revoked.
 */
export const agent_keys = sqliteTable("agent_keys", {
  key_id: uuid().primaryKey(),
  name: text().notNull().unique(),
  key_hash: text().notNull().unique(),
  /** First characters of the key, so a person can tell keys apart. */
  key_hint: text().notNull(),
  on_behalf_of: text().notNull(),
  lanes: json<Array<(typeof E.AGENT_LANE)[number]>>().notNull(),
  daily_cap_usd: real().notNull(),
  expires_at: text().notNull(),
  created_by: text().notNull(),
  created_at: now().notNull(),
  revoked_at: text(),
  revoked_by: text(),
  last_used_at: text(),
});

/**
 * D-079. An agent's ask for something only a person may do (rules.ts rule 12). It shows in
 * Today; the person does the act there, and the request records how it ended.
 */
export const agent_requests = sqliteTable(
  "agent_requests",
  {
    request_id: uuid().primaryKey(),
    agent_name: text().notNull(),
    on_behalf_of: text().notNull(),
    kind: text({ enum: E.AGENT_REQUEST_KIND }).notNull(),
    rfp_id: text(),
    /** The answers, library entries or other rows the ask is about. */
    object_ids: json<string[]>().notNull().default([]),
    /** The agent's one-line ask, shown as the card's title. */
    summary: text().notNull(),
    /** Why the agent thinks the person should say yes. Agent-written: shown as the agent's words. */
    rationale: text(),
    /** D-189: the confirm act a person is asked to do on its page, and the input the agent named for it, checked when filed and again when read. */
    act: text(),
    act_input: json<Record<string, unknown>>(),
    status: text({ enum: E.AGENT_REQUEST_STATUS }).notNull().default("open"),
    created_at: now().notNull(),
    decided_by: text(),
    decided_at: text(),
    decision_note: text(),
  },
  (t) => [index("agent_requests_status_idx").on(t.status, t.created_at)],
);

/**
 * D-103. Where an agent is woken: one address per key, set by a person. The platform posts a
 * short signed note (ids and links, never buyer or answer text) and the agent does the work
 * through its key. The signing secret and a Claude routine token are stored so each post can
 * be signed; the page shows only their first characters.
 */
export const agent_hooks = sqliteTable("agent_hooks", {
  hook_id: uuid().primaryKey(),
  key_id: text().notNull().unique(),
  url: text().notNull(),
  format: text({ enum: E.AGENT_HOOK_FORMAT }).notNull(),
  secret: text().notNull(),
  token: text(),
  created_by: text().notNull(),
  created_at: now().notNull(),
  /** Failed posts in a row. Twenty turn the address off until a person saves it again. */
  failures: integer().notNull().default(0),
  disabled_at: text(),
  disabled_reason: text(),
  last_delivery_at: text(),
  last_status: text(),
});

/**
 * D-103. A playbook an agent runs when something wakes it: a time of day, or an event in the
 * log after `cursor_sequence`. One per key and playbook.
 */
export const agent_routines = sqliteTable(
  "agent_routines",
  {
    routine_id: uuid().primaryKey(),
    key_id: text().notNull(),
    playbook: text({ enum: E.AGENT_PLAYBOOK }).notNull(),
    wake_on: text({ enum: E.AGENT_WAKE_EVENT }).notNull(),
    /** Scheduled routines: wall-clock time in the TSI zone ("07:30") and ISO weekdays (1 = Monday). */
    at_time: text(),
    days: json<number[]>(),
    next_fire_at: text(),
    /** Event routines: the last workflow event sequence already looked at. */
    cursor_sequence: integer(),
    created_by: text().notNull(),
    created_at: now().notNull(),
    last_fired_at: text(),
  },
  (t) => [uniqueIndex("agent_routines_key_playbook_idx").on(t.key_id, t.playbook)],
);

/** D-103. The outbox: each wake-up waits here until its post succeeds or runs out of tries. */
export const agent_deliveries = sqliteTable(
  "agent_deliveries",
  {
    delivery_id: uuid().primaryKey(),
    hook_id: text().notNull(),
    key_id: text().notNull(),
    routine_id: text(),
    playbook: text({ enum: E.AGENT_PLAYBOOK }),
    /** One wake-up per routine and cause, so a restart can't send it twice. */
    dedupe_key: text().notNull().unique(),
    payload: json<Record<string, unknown>>().notNull(),
    status: text({ enum: E.AGENT_DELIVERY_STATUS }).notNull().default("pending"),
    attempts: integer().notNull().default(0),
    next_attempt_at: text().notNull(),
    last_status: text(),
    created_at: now().notNull(),
    sent_at: text(),
  },
  (t) => [index("agent_deliveries_due_idx").on(t.status, t.next_attempt_at)],
);

/**
 * The turns between one person and Ask, filed under an RFP, Across RFPs
 * or the Library. Only its owner (`actor_id`) reads it. `marked_at` is set the first time it reads
 * text from outside TSI and is never cleared. A pinned or shared conversation keeps its turns
 * past the 90 days the rest are kept.
 */
export const ask_conversations = sqliteTable(
  "ask_conversations",
  {
    conversation_id: uuid().primaryKey(),
    person_id: text().notNull(),
    actor_id: text().notNull(),
    scope: text({ enum: E.ASK_SCOPE }).notNull(),
    /** Set when scope is `rfp`. Deleting the RFP (D-145) deletes its conversations. */
    rfp_id: text().references(() => rfp_opportunities.rfp_id),
    title: text(),
    marked_at: text(),
    pinned_at: text(),
    shared_at: text(),
    created_at: now().notNull(),
    updated_at: now().notNull(),
  },
  (t) => [index("ask_conversations_actor_idx").on(t.actor_id, t.updated_at)],
);

/**
 * One message from a person and everything Ask did until it answered. Its id,
 * `ask.<person>.<id>`, is the correlation id of every event and run in it. `steps` counts the steps
 * saved; a running turn whose heartbeat goes quiet comes back as `interrupted` with what finished.
 * An edited question is a new turn that `replaces_turn_id` the old one, which is kept.
 */
export const ask_turns = sqliteTable(
  "ask_turns",
  {
    turn_id: text().primaryKey(),
    conversation_id: text()
      .notNull()
      .references(() => ask_conversations.conversation_id, { onDelete: "cascade" }),
    ordinal: integer().notNull(),
    actor_id: text().notNull(),
    status: text({ enum: E.ASK_TURN_STATUS }).notNull().default("running"),
    tier: text({ enum: E.MODEL_TIER }).notNull(),
    /** Where the message was sent from: the page's path, the RFP, the questions picked and the text selected, which the panel shows with the question. Kept as the person's message is. */
    context: json<Record<string, unknown>>().notNull().default({}),
    steps: integer().notNull().default(0),
    replaces_turn_id: text(),
    /** How many times its maker pressed Retry on it after it failed: it resumes, at most three times. */
    retries: integer().notNull().default(0),
    /** The sentence shown with a turn that didn't end done ("Interrupted by an update"). */
    note: text(),
    started_at: now().notNull(),
    heartbeat_at: text(),
    finished_at: text(),
  },
  (t) => [
    uniqueIndex("ask_turns_conversation_ordinal_idx").on(t.conversation_id, t.ordinal),
    // One running turn per conversation, held by the database across processes.
    uniqueIndex("ask_turns_one_running_idx")
      .on(t.conversation_id)
      .where(sql`${t.status} = 'running'`),
    index("ask_turns_status_idx").on(t.status, t.heartbeat_at),
    // The super admin's trace on Settings › System: this week's turns, newest first.
    index("ask_turns_started_idx").on(t.started_at),
  ],
);

/**
 * A turn's words and tool calls, as AI SDK message parts, saved whole at
 * each step boundary: step 0 is the person's message, step n the nth step of Ask's answer. Review
 * link tokens and keys are taken out before a part is saved.
 */
export const ask_parts = sqliteTable(
  "ask_parts",
  {
    part_id: uuid().primaryKey(),
    turn_id: text()
      .notNull()
      .references(() => ask_turns.turn_id, { onDelete: "cascade" }),
    role: text({ enum: E.ASK_ROLE }).notNull(),
    step: integer().notNull(),
    ordinal: integer().notNull(),
    part: json<Record<string, unknown>>().notNull(),
    created_at: now().notNull(),
  },
  (t) => [uniqueIndex("ask_parts_turn_ordinal_idx").on(t.turn_id, t.ordinal)],
);

/**
 * "This was wrong." A person's flag on one of their own finished turns, with an optional line of what
 * was wrong. It is the person's choice to show that question and Ask's answer to the people who
 * tune Ask (a super admin on Settings › System), and nothing else: it is never sent to a model and
 * never read into a turn. Deleting the turn (the 90 days, the person deleting the conversation)
 * takes the flag. `label` is a super admin's call once they have looked: a real miss, or fine.
 */
export const ask_turn_flags = sqliteTable(
  "ask_turn_flags",
  {
    turn_id: text()
      .primaryKey()
      .references(() => ask_turns.turn_id, { onDelete: "cascade" }),
    actor_id: text().notNull(),
    note: text(),
    flagged_at: now().notNull(),
    label: text({ enum: E.ASK_FLAG_LABEL }),
    labeled_by: text(),
    labeled_at: text(),
  },
  (t) => [index("ask_turn_flags_flagged_idx").on(t.flagged_at)],
);

/**
 * D-188. Every RFP a conversation's turns read or changed, so Conversations can list "This
 * RFP". Written from saved parts only, in the same transaction, once per RFP; never a practice RFP.
 * Deleting the conversation or the RFP takes its rows.
 */
export const ask_conversation_rfps = sqliteTable(
  "ask_conversation_rfps",
  {
    conversation_id: text()
      .notNull()
      .references(() => ask_conversations.conversation_id, { onDelete: "cascade" }),
    rfp_id: text()
      .notNull()
      .references(() => rfp_opportunities.rfp_id, { onDelete: "cascade" }),
    first_at: now().notNull(),
  },
  (t) => [primaryKey({ columns: [t.conversation_id, t.rfp_id] }), index("ask_conversation_rfps_rfp_idx").on(t.rfp_id)],
);

/**
 * D-191. A table Ask drew, added by its person to Insights: the question, never the answer. Filled
 * again from its page for whoever looks, every time Insights opens (lib/insights/kept.ts). It holds
 * no cell, no text and no turn, so deleting the conversation it came from leaves it. `rfp_id` is the
 * page's RFP, so deleting the RFP (D-145) takes it; null for a page that belongs to none.
 */
export const insight_tables = sqliteTable(
  "insight_tables",
  {
    table_id: uuid().primaryKey(),
    actor_id: text().notNull(),
    title: text().notNull(),
    block: text({ enum: ["table"] }).notNull(),
    /** The page as reads of it are matched (`pageKey`): its path and its query. */
    from_path: text().notNull(),
    list: text().notNull(),
    columns: json<string[]>().notNull(),
    sort: json<{ by: string; dir: "asc" | "desc" }>(),
    row_limit: integer(),
    rfp_id: text().references(() => rfp_opportunities.rfp_id, { onDelete: "cascade" }),
    created_at: now().notNull(),
  },
  (t) => [index("insight_tables_actor_idx").on(t.actor_id, t.created_at), index("insight_tables_rfp_idx").on(t.rfp_id)],
);

/**
 * D-218. A file a person attached in Ask, stored once at `data/ask/<file_id>/<file_id><ext>` (`lib/ask/files.ts`).
 * The name it came with is kept only here, cleaned, and never makes a path. Only its person can name it in
 * a message or an act; anyone else's id reads as missing. Ask never reads its words: an act its person
 * presses puts it in the library or a package, held to that page's own limits. Never deleted.
 */
export const ask_files = sqliteTable(
  "ask_files",
  {
    file_id: uuid().primaryKey(),
    actor_id: text().notNull(),
    name: text().notNull(),
    /** The extension, lowercased with its dot (".pdf"), or "" for a name without one. */
    ext: text().notNull(),
    mime: text().notNull(),
    size_bytes: integer().notNull(),
    sha256: text().notNull(),
    stored_path: text().notNull(),
    created_at: now().notNull(),
  },
  (t) => [index("ask_files_actor_idx").on(t.actor_id, t.created_at)],
);

/**
 * D-215. A note for Ask: one line in a person's own words about how Ask should work, read into every
 * turn after the manual (`lib/ask/notes.ts`). "mine" is read only in its person's turns; "team" in
 * everyone's, and any writer edits it. Ask only proposes one on a card its person presses, never in a
 * conversation that read outside text. A removed note is kept, with who removed it and when.
 */
export const ask_notes = sqliteTable(
  "ask_notes",
  {
    note_id: uuid().primaryKey(),
    scope: text({ enum: ["mine", "team"] }).notNull(),
    /** The person a "mine" note is for, by actor id; null for a team note. */
    owner_id: text(),
    text: text().notNull(),
    created_by: text().notNull(),
    created_at: now().notNull(),
    edited_by: text(),
    edited_at: text(),
    removed_by: text(),
    removed_at: text(),
  },
  (t) => [index("ask_notes_scope_idx").on(t.scope, t.owner_id)],
);

/**
 * D-222. The RFP's own files for its response (exhibits): certificates, financial statements, sample
 * reports. Each is a file with versions; a person ties it to the requirements it answers. Its number is
 * never stored: exhibits are numbered by where the response first refers to them (`lib/exhibits/read.ts`).
 * Taking one off the RFP hides it and keeps it; files are never deleted.
 */
export const rfp_exhibits = sqliteTable(
  "rfp_exhibits",
  {
    exhibit_id: uuid().primaryKey(),
    rfp_id: text().notNull().references(() => rfp_opportunities.rfp_id),
    /** The version in use. Every use points at the exhibit, so a new version shows everywhere at once. */
    version_id: text().notNull(),
    /** The library document it was copied from, when it came from the library. */
    from_content_item_id: text(),
    added_by: text().notNull(),
    added_at: now().notNull(),
    taken_off_by: text(),
    taken_off_at: text(),
  },
  (t) => [index("rfp_exhibits_rfp_idx").on(t.rfp_id)],
);

/** D-222. One file of an exhibit, stored once at `data/exhibits/<rfp_id>/<exhibit_id>/<version_id><ext>`. Never deleted. */
export const exhibit_versions = sqliteTable(
  "exhibit_versions",
  {
    version_id: uuid().primaryKey(),
    exhibit_id: text().notNull(),
    /** 1, 2, 3 in the order they were added. */
    n: integer().notNull(),
    /** The name it came with, cleaned; it never makes a path. */
    name: text().notNull(),
    ext: text().notNull(),
    mime: text().notNull(),
    size_bytes: integer().notNull(),
    sha256: text().notNull(),
    stored_path: text().notNull(),
    /** How it came: chosen on the page, copied from the library, from a file attached in Ask, from a Word copy, or (D-401) an expert's file put in for a form. */
    how: text({ enum: ["upload", "library", "ask_file", "word_import", "expert_file"] }).notNull(),
    added_by: text().notNull(),
    added_at: now().notNull(),
  },
  (t) => [uniqueIndex("exhibit_versions_exhibit_idx").on(t.exhibit_id, t.n)],
);

/** D-222. An exhibit tied to a requirement it answers. Untying keeps the row, with who untied it and when. */
export const exhibit_ties = sqliteTable(
  "exhibit_ties",
  {
    tie_id: uuid().primaryKey(),
    exhibit_id: text().notNull(),
    requirement_id: text().notNull(),
    rfp_id: text().notNull(),
    tied_by: text().notNull(),
    tied_at: now().notNull(),
    untied_by: text(),
    untied_at: text(),
  },
  (t) => [index("exhibit_ties_requirement_idx").on(t.requirement_id), index("exhibit_ties_exhibit_idx").on(t.exhibit_id)],
);

/**
 * D-233. A picture in an answer's box of an uploaded Word copy that differs from the answer's
 * graphics, compared by sha256: a different picture where a graphic sits (a new version), a new
 * picture, or a graphic taken out. Each waits on the Changes from Word page beside the words until a
 * person accepts or keeps it. The picture's bytes stay in the uploaded file (`media`, its part).
 */
export const word_pictures = sqliteTable(
  "word_pictures",
  {
    picture_id: uuid().primaryKey(),
    document_import_id: text().notNull(),
    rfp_id: text().notNull(),
    requirement_id: text().notNull(),
    kind: text({ enum: ["new_version", "new_graphic", "taken_out"] }).notNull(),
    /** The graphic it is about; null for a new picture. */
    exhibit_id: text(),
    /** The answer's version the copy was made from. */
    base_version: integer().notNull(),
    /** A new picture: how many paragraphs of words stand before it in the box. */
    after: integer(),
    /** The picture's part in the uploaded file ("word/media/image3.png"); null when taken out. */
    media: text(),
    name: text(),
    sha256: text(),
    decision: text({ enum: ["pending", "accepted", "rejected"] }).notNull().default("pending"),
    decided_by: text(),
    decided_at: text(),
    /** What accepting made: the exhibit a new picture became, or the version number. */
    result: text(),
    created_at: now().notNull(),
  },
  (t) => [index("word_pictures_import_idx").on(t.document_import_id), index("word_pictures_requirement_idx").on(t.requirement_id)],
);

/**
 * D-234. What the AI read in a picture, once per picture by its sha256 (AI-TASK-038), so the same
 * bytes in another answer or RFP cost nothing. The description and words stand in for the picture
 * where Ask and library search read text. A failed read keeps its sentence and is not read again;
 * nothing retries it on its own.
 */
export const picture_reads = sqliteTable("picture_reads", {
  sha256: text().primaryKey(),
  status: text({ enum: ["read", "failed"] }).notNull(),
  description: text(),
  words: text(),
  /** The run that read it; the model and cost are on it. */
  ai_run_id: text(),
  message: text(),
  read_at: now().notNull(),
});

/**
 * D-239. What a person told the team about the app: a bug or an idea, in their own words, with
 * where they were when they sent it (the page's path and query, which hold ids only, and the RFP).
 * A screenshot, when they add one, is a file on the volume at `data/feedback/<sha256>.webp`; the row
 * holds its hash. A super admin, or their agent key, answers on `feedback_replies` and sets the status.
 * `seen_at` is when the sender last opened the note's answers, so Today shows a new answer once.
 */
export const feedback_notes = sqliteTable(
  "feedback_notes",
  {
    note_id: uuid().primaryKey(),
    actor_id: text().notNull(),
    kind: text({ enum: E.FEEDBACK_KIND }).notNull(),
    body: text().notNull(),
    path: text(),
    rfp_id: text().references(() => rfp_opportunities.rfp_id, { onDelete: "set null" }),
    /** The page's title as the browser showed it. */
    page_title: text(),
    /** "1280×800": the window, for a layout bug. */
    viewport: text(),
    /** The deploy it was sent from (the commit), to tell a fixed bug from an old one. */
    build: text(),
    picture_sha256: text(),
    /** How it was sent: "button" from the page's box, "ask" from an Ask card. */
    via: text({ enum: E.VIA }).notNull(),
    status: text({ enum: E.FEEDBACK_STATUS }).notNull().default("received"),
    status_by: text(),
    status_at: text(),
    seen_at: text(),
    sent_at: now().notNull(),
  },
  (t) => [index("feedback_notes_actor_idx").on(t.actor_id, t.sent_at), index("feedback_notes_status_idx").on(t.status)],
);

/** D-239. The answers on a feedback note, and the sender's own replies to them, in order. Never changed once written. */
export const feedback_replies = sqliteTable(
  "feedback_replies",
  {
    reply_id: uuid().primaryKey(),
    note_id: text()
      .notNull()
      .references(() => feedback_notes.note_id, { onDelete: "cascade" }),
    /** A person's actor id, or an agent's (`agent.<name>`). */
    author_id: text().notNull(),
    body: text().notNull(),
    written_at: now().notNull(),
  },
  (t) => [index("feedback_replies_note_idx").on(t.note_id, t.written_at)],
);

/**
 * The request limits' counts (D-052), kept in the database so a restart doesn't hand a
 * password guesser or a flood a fresh window. One row per counter and key (an address, or an agent
 * key's id), holding the current fixed window. Rows whose window has passed are pruned as hits arrive.
 * Also counts the browser's CSP reports per directive for Settings › System.
 */
export const request_counters = sqliteTable(
  "request_counters",
  {
    scope: text().notNull(),
    key: text().notNull(),
    /** Epoch milliseconds the current window opened. */
    window_start: integer().notNull(),
    count: integer().notNull(),
  },
  (t) => [primaryKey({ columns: [t.scope, t.key] }), index("request_counters_window_idx").on(t.window_start)],
);

/**
 * D-264. A saved Library view: a name, the Library's filters as its URL carries them, and the person
 * it is assigned to. It holds rules, not entries, so entries that match come in and settled ones drop
 * off by themselves (lib/library/views.ts). Removing one archives it; rows are never deleted.
 */
export const library_views = sqliteTable(
  "library_views",
  {
    view_id: uuid().primaryKey(),
    name: text().notNull(),
    /** JSON of the Library's params ({ "cleanup": "facts", "lob": "ARM", "sort": "used" }), read back through parseLibraryParams. */
    filters: text().notNull(),
    /** Who works it; null for a view nobody is assigned. */
    assignee_id: text().references(() => people.person_id, { onDelete: "set null" }),
    created_by: text().notNull(),
    created_at: now().notNull(),
    updated_at: now().notNull(),
    archived_at: text(),
    archived_by: text(),
  },
  (t) => [index("library_views_assignee_idx").on(t.assignee_id, t.archived_at)],
);
export type LibraryViewRow = typeof library_views.$inferSelect;

/**
 * A slow match kept per item (lib/library/held-matches.ts): the Library Inbox's closest entry for each candidate. Kept in
 * the database, not only in memory, so every part of the server reads the same matches and a deploy starts with them:
 * the server never works every candidate out again inside a request. `name` carries the matcher's version, `stamp` is
 * what the match was worked out against. Only the match is kept, never the item; erasing and deleting clear the table.
 */
export const held_matches = sqliteTable(
  "held_matches",
  {
    name: text().notNull(),
    key: text().notNull(),
    stamp: text().notNull(),
    /** JSON of the match (null for no match). */
    match: text().notNull(),
    /** Epoch milliseconds it was last worked out. */
    put_at: integer().notNull(),
  },
  (t) => [primaryKey({ columns: [t.name, t.key] }), index("held_matches_put_idx").on(t.name, t.put_at)],
);

/** D-591. A writer's own words for one question, cited as a source outside the library (retrieve/writer-words.ts). */
export const writer_words = sqliteTable(
  "writer_words",
  {
    writer_word_id: uuid().primaryKey(),
    rfp_id: text()
      .notNull()
      .references(() => rfp_opportunities.rfp_id),
    requirement_id: text().notNull(),
    actor_id: text().notNull(),
    words: text().notNull(),
    via: text({ enum: ["ask", "page"] }).notNull(),
    proposed_change_id: text(),
    created_at: now().notNull(),
    taken_back_at: text(),
    taken_back_by: text(),
  },
  (t) => [index("writer_words_question_idx").on(t.rfp_id, t.requirement_id)],
);
