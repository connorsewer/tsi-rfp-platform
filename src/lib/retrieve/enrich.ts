import { randomUUID } from "node:crypto";
import { and, desc, eq, isNotNull, notInArray, sql } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { LINE_OF_BUSINESS } from "@/lib/domain/enums";
import { ai_runs, content_items, domain_owners, workflow_events } from "@/lib/domain/schema";
import type { AiGateway, AiRunResult, JudgeFeature, JudgeQuestion, JudgeResult } from "@/lib/ai-gateway/contracts";
import { readChoice, readNoul } from "@/lib/ai-gateway/judge-read";
import { policy } from "@/config/policy";
import { readStaleness } from "@/lib/library/stale-read";
import { staleText } from "@/lib/library/staleness";
import type { LibraryItemSummarizerInput, LibraryItemSummaryOutputT } from "@/lib/ai-gateway/tasks";
import { shelfOf } from "@/lib/library/shelves";
import { CONTENT_DOMAIN_KEYWORDS, domainDescription } from "./domains";
import { ensureFts, indexContentItem, metadataTagText, tagText } from "./fts";
import { DOC_TYPES, DOC_TYPE_LABELS } from "./import/document-classify";
import { contentHash } from "./import";
import { plainText } from "@/lib/text/rich";
import { RETIRED_TRUST } from "@/lib/domain/trust-sets";

/**
 * The library tagging pass (D-020). Per item, one TypeSafe Jev judge call proposes a topic, a
 * line of business and, for a file the filename rules couldn't place, a document type; a second
 * asks the library's one out-of-date question (A-05, library/staleness.ts); one AI-TASK-012 call on the fast tier writes a summary line and reads the
 * issuer and dates in a document. Results go to `metadata.enrichment`.
 *
 * What it changes: a topic at `policy.library.topic_accept` or above joins the item's tags; a document with
 * no date in its filename gets its review date from a date the text states. Nothing else is
 * applied, and trust status is never touched.
 *
 * Caps: `maxUsd` of OpenAI spend in this run (ai_runs under the run's correlation id) and
 * `maxJudgeCalls` Jev calls (TypeSafe returns no price). Resumable: an item enriched at its
 * current content hash is skipped, so a capped run picks up where it stopped. Most-used first.
 */

const TEXT_CHARS = 4_000;

export interface Enrichment {
  content_hash: string;
  at: string;
  summary: string | null;
  issuer: string | null;
  valid_through_read: string | null;
  effective_date_read: string | null;
  topic_suggestion: { value: string; probability: number } | null;
  topics_added: string[];
  lob_suggestion: { value: string; probability: number } | null;
  /** Before D-063 the tagging pass asked its own out-of-date question. Now `metadata.stale_read` holds the read. */
  out_of_date_probability?: number | null;
  out_of_date?: boolean;
  /** Answers only (D-027): Jev's probability that the answer is written for one client or contract. */
  client_specific_probability?: number | null;
  client_specific?: boolean;
  doc_type_suggestion: { value: string; probability: number } | null;
  /** D-045: the SME map subject ("Information security: policies") Jev reads the item as. */
  subject_suggestion?: { value: string; probability: number } | null;
  /** D-045, answers: the question the answer answers, as the summarizer wrote it. */
  question?: string | null;
  judge_run_id: string | null;
  summary_run_id: string | null;
  judge_calibrated: boolean | null;
}

export interface EnrichDeps {
  judge: (state: Record<string, unknown>, questions: JudgeQuestion[], opts: { rfp_id: null; correlation_id: string; cache?: boolean; feature?: JudgeFeature }, db: Db) => Promise<JudgeResult>;
  summarize: (input: LibraryItemSummarizerInput, opts: { rfp_id: null; correlation_id: string }, db: Db) => Promise<AiRunResult<LibraryItemSummaryOutputT>>;
}

export interface EnrichOptions {
  maxUsd?: number;
  maxJudgeCalls?: number;
  /** Stop after this many items (a trial run). */
  limit?: number;
  concurrency?: number;
  /** Skip the Jev half or the summary half. */
  skipJudge?: boolean;
  skipSummary?: boolean;
  correlation_id?: string;
  onProgress?: (message: string) => void;
}

export interface EnrichReport {
  correlation_id: string;
  candidates: number;
  done: number;
  already_done: number;
  topics_added: number;
  out_of_date: number;
  dates_read: number;
  failed: Array<{ id: string; title: string; error: string }>;
  judge_calls: number;
  spend_usd: number;
  stopped: null | "spend_cap" | "judge_cap" | "limit" | "spend_ceiling";
  /** D-045: answers that took the summarizer's plain question as their title. */
  retitled?: number;
  /** Entries edited while their read ran; left as the person wrote them. */
  skipped_changed?: number;
}

const TOPICS = Object.keys(CONTENT_DOMAIN_KEYWORDS);
const LOB_WORDS: Record<string, string> = {
  ARM: "accounts receivable management, third-party and first-party collections",
  HCRCM: "healthcare revenue cycle management",
  CXBPO: "call center, customer experience and business process outsourcing",
  DEBTNEXT: "DebtNext software platform",
  LOAN_SERVICING: "loan servicing (UAS)",
  VETVANTAGE: "VetVantage, veterans and government programs",
  TSI_CANADA: "TSI Canada",
  OTHER: "TSI as a company, not one line of business",
};

/**
 * D-045. A title that is a pasted requirement or heading, not a question, gets the summarizer's
 * plain question instead. The original stays as an alternate question.
 */
export function needsRetitle(title: string): boolean {
  const t = title.trim();
  return !t.endsWith("?") || t.length > 150;
}

const usableQuestion = (q: string | null | undefined): q is string => !!q && q.trim().endsWith("?") && q.trim().length >= 8 && q.trim().length <= 160;

export interface JudgeExtras {
  /** Responsive's "Source:" tags: the bids the answer was first written for (D-045). */
  writtenFor?: string[];
  /** The SME map's subject areas, when a map is loaded (D-045). */
  subjects?: string[];
}

export function judgeQuestions(isUnplacedFile: boolean, isAnswer = false, extras: JudgeExtras = {}): JudgeQuestion[] {
  const qs: JudgeQuestion[] = [
    {
      kind: "choice",
      id: "topic",
      question: "Which subject area does this library item mainly answer questions about?",
      options: [...TOPICS, "none"],
      descriptions: { ...Object.fromEntries(TOPICS.map((t) => [t, domainDescription(t)])), none: "none of these" },
    },
    {
      kind: "choice",
      id: "lob",
      question: "Which TSI line of business is this library item about?",
      options: [...LINE_OF_BUSINESS],
      descriptions: LOB_WORDS,
    },
  ];
  if (isAnswer) {
    const named = extras.writtenFor?.length ? extras.writtenFor.join(" or ") : null;
    qs.push({
      kind: "noul",
      id: "client_specific",
      question: named
        ? `This answer was first written for a bid to ${named}. Does its text name ${named}, their program, their dates or their terms, so it could not be reused as it stands for another client?`
        : "Is this answer written for one particular client, contract or RFP (it names that client, their program, their dates or terms), so it could not be reused as it stands for another client?",
    });
  }
  if (extras.subjects?.length) {
    qs.push({
      kind: "choice",
      id: "subject",
      question: "Which of these subject areas does this library item mainly belong to?",
      options: [...extras.subjects, "none"],
      descriptions: { none: "none of these" },
    });
  }
  if (isUnplacedFile) {
    const types = DOC_TYPES.filter((t) => t !== "sme_list");
    qs.push({
      kind: "choice",
      id: "doc_type",
      question: "What kind of document is this?",
      options: [...types],
      descriptions: Object.fromEntries(types.map((t) => [t, DOC_TYPE_LABELS[t]])),
    });
  }
  return qs;
}

function best(r: JudgeResult, id: string): { value: string; probability: number } | null {
  const a = readChoice(r, id);
  return a && { value: a.choice, probability: a.probability };
}

/** The SME map's subject areas, for the subject question. Empty when no map is loaded. */
export function smeSubjects(db: Db): string[] {
  const rows = db
    .selectDistinct({ subject: domain_owners.subdomain })
    .from(domain_owners)
    .where(and(isNotNull(domain_owners.subdomain), sql`${domain_owners.effective_to} IS NULL`))
    .all();
  return rows.map((r) => r.subject!).filter(Boolean).sort();
}

async function runSpend(db: Db, correlation_id: string): Promise<number> {
  const row = db
    .select({ usd: sql<number>`coalesce(sum(${ai_runs.cost_usd}), 0)` })
    .from(ai_runs)
    .where(eq(ai_runs.correlation_id, correlation_id))
    .get();
  // Jev runs carry a null cost (or TYPESAFE_PRICE_PER_CALL_USD); only priced rows add up.
  return row?.usd ?? 0;
}

export async function enrichLibrary(db: Db, deps: EnrichDeps, opts: EnrichOptions = {}): Promise<EnrichReport> {
  const correlation_id = opts.correlation_id ?? `enrich-${randomUUID()}`;
  const subjects = smeSubjects(db);
  const maxUsd = opts.maxUsd ?? 3;
  const maxJudge = opts.maxJudgeCalls ?? 5_000;
  const say = (m: string) => opts.onProgress?.(m);
  const ctx = { rfp_id: null, correlation_id } as const;
  ensureFts(db);

  const rows = db
    .select()
    .from(content_items)
    .where(notInArray(content_items.trust_status, [...RETIRED_TRUST]))
    .orderBy(desc(sql`coalesce(${content_items.usage_count}, 0)`), content_items.title)
    .all();
  // A duplicate folded into another answer (refine, D-027) is never drafted from, so it isn't tagged either.
  const todo = rows.filter((r) => {
    const m = r.metadata as { enrichment?: Enrichment; refine?: { duplicate_of?: string } };
    return m.enrichment?.content_hash !== r.content_hash && !m.refine?.duplicate_of;
  });
  const report: EnrichReport = {
    correlation_id,
    candidates: rows.length,
    done: 0,
    already_done: rows.length - todo.length,
    topics_added: 0,
    out_of_date: 0,
    dates_read: 0,
    failed: [],
    judge_calls: 0,
    spend_usd: 0,
    stopped: null,
  };
  say(`${todo.length} items to enrich (${report.already_done} already done), caps $${maxUsd} and ${maxJudge} Jev calls`);

  let next = 0;
  const stop = (why: NonNullable<EnrichReport["stopped"]>) => {
    report.stopped ??= why;
  };

  async function one(item: (typeof rows)[number]) {
    const meta = (item.metadata ?? {}) as Record<string, unknown>;
    const shelf = shelfOf(item);
    const isDoc = item.content_type === "attachment";
    const text = plainText(item.content_text_or_reference).slice(0, TEXT_CHARS);
    const e: Enrichment = {
      content_hash: item.content_hash,
      at: new Date().toISOString(),
      summary: null,
      issuer: null,
      valid_through_read: null,
      effective_date_read: null,
      topic_suggestion: null,
      topics_added: [],
      lob_suggestion: null,
      doc_type_suggestion: null,
      judge_run_id: null,
      summary_run_id: null,
      judge_calibrated: null,
    };

    if (!opts.skipJudge) {
      report.judge_calls++;
      const isAnswer = item.content_type === "atomic_answer" || item.content_type === "past_response_example";
      const writtenFor = Array.isArray(meta.written_for) ? (meta.written_for as string[]) : [];
      const r = await deps.judge({ title: item.title, text, shelf }, judgeQuestions(isDoc && shelf === "documents", isAnswer, { writtenFor, subjects }), { ...ctx, feature: "library_tagging" }, db);
      e.judge_run_id = r.ai_run_id;
      e.judge_calibrated = r.calibrated;
      e.topic_suggestion = best(r, "topic");
      e.lob_suggestion = best(r, "lob");
      e.doc_type_suggestion = best(r, "doc_type");
      if (subjects.length) e.subject_suggestion = best(r, "subject");
      const cs = readNoul(r, "client_specific");
      if (cs !== null) {
        e.client_specific_probability = cs;
        e.client_specific = cs >= policy.library.client_specific_accept.value;
      }
      const t = e.topic_suggestion;
      if (t && t.value !== "none" && t.probability >= policy.library.topic_accept.value && !item.domain_tags.includes(t.value)) e.topics_added = [t.value];
    }

    if (!opts.skipSummary) {
      const r = await deps.summarize(
        {
          content_item_id: item.content_item_id,
          kind: isDoc ? "document" : item.content_type === "atomic_answer" ? "answer" : "article",
          document_type: isDoc ? ((meta.doc_type_label as string) ?? null) : null,
          title: item.title,
          text,
        },
        ctx,
        db,
      );
      e.summary_run_id = r.ai_run_id;
      const out = r.output.status === "ok" ? r.output.result : null;
      if (out) {
        // The shared prompt asks for citations; a catalogue line doesn't want "(source: <id>)".
        e.summary = out.summary.replace(/\s*\((?:source|sources|id)s?:[^)]*\)/gi, "").trim() || null;
        if (isDoc) {
          e.issuer = out.issuer;
          e.valid_through_read = out.valid_through;
          e.effective_date_read = out.effective_date;
        } else if (item.content_type === "atomic_answer") e.question = out.question?.trim() || null;
      }
    }

    // D-045: an unreviewed answer whose title isn't a question takes the plain question. The
    // import keeps it while the source title stays the same (metadata.retitled).
    let title = item.title;
    let content_hash = item.content_hash;
    let retitle: Record<string, unknown> = {};
    if (item.trust_status === "imported_unreviewed" && !meta.edited_in_app && needsRetitle(item.title) && usableQuestion(e.question)) {
      title = e.question.trim();
      content_hash = contentHash(title, item.content_text_or_reference);
      e.content_hash = content_hash;
      const alternates = String(meta.alternate_questions ?? "");
      retitle = {
        retitled: { from: item.title, to: title, at: e.at },
        alternate_questions: alternates.split("\n").some((a) => a.trim() === item.title.trim()) ? alternates : [alternates.trim(), item.title].filter(Boolean).join("\n"),
      };
      report.retitled = (report.retitled ?? 0) + 1;
    }

    // The reads above take seconds to minutes. Someone may have edited the entry meanwhile
    // (text, title, trust, tags): write only onto the row as it is now, and not at all if its text moved.
    const now = db
      .select({ content_hash: content_items.content_hash, title: content_items.title, trust_status: content_items.trust_status, domain_tags: content_items.domain_tags, metadata: content_items.metadata })
      .from(content_items)
      .where(eq(content_items.content_item_id, item.content_item_id))
      .get();
    if (!now || now.content_hash !== item.content_hash || now.title !== item.title || now.trust_status !== item.trust_status) {
      report.skipped_changed = (report.skipped_changed ?? 0) + 1;
      return;
    }
    const domain_tags = [...new Set([...(now.domain_tags ?? item.domain_tags), ...e.topics_added])];
    // A date the file states sets the review date only when the filename carried none.
    const next_review_due_at = isDoc && !meta.valid_through && e.valid_through_read ? e.valid_through_read : item.next_review_due_at;
    if (next_review_due_at !== item.next_review_due_at) report.dates_read++;
    const metadata = { ...((now.metadata ?? meta) as Record<string, unknown>), ...retitle, enrichment: e };
    db.update(content_items)
      .set({ title, content_hash, domain_tags, next_review_due_at, metadata })
      .where(and(eq(content_items.content_item_id, item.content_item_id), eq(content_items.content_hash, item.content_hash)))
      .run();
    if (e.topics_added.length || e.summary || title !== item.title) {
      indexContentItem(db, {
        content_item_id: item.content_item_id,
        title,
        body: item.content_text_or_reference,
        // The source's own tag words stay indexed beside the summary.
        tags: tagText(metadataTagText(metadata), item.line_of_business_tags, domain_tags),
      });
    }
    // A-05: after the retitle, so the read is kept against the text the entry now has.
    if (!opts.skipJudge) {
      report.judge_calls++;
      const judge: Pick<AiGateway, "judge"> = { judge: (state, questions, o) => deps.judge(state, questions, { ...ctx, cache: o.cache, feature: o.feature }, db) };
      const { reads } = await readStaleness(db, judge, [{ source_id: item.content_item_id, text: staleText(title, item.content_text_or_reference) }], { ...ctx, feature: "library_stale" });
      if (reads.some((r) => r.probability >= policy.drafting.stale_read_accept.value)) report.out_of_date++;
    }
    report.topics_added += e.topics_added.length;
    report.done++;
  }

  async function worker() {
    while (!report.stopped) {
      if (opts.limit !== undefined && next >= opts.limit) return stop("limit");
      // Jev audit: each entry makes two reads (tags, then the stale read), so the cap counts reads, not entries.
      if (!opts.skipJudge && report.judge_calls >= maxJudge) return stop("judge_cap");
      report.spend_usd = await runSpend(db, correlation_id);
      if (report.spend_usd >= maxUsd) return stop("spend_cap");
      const item = todo[next++];
      if (!item) return;
      try {
        await one(item);
      } catch (err) {
        const error = err as Error;
        if (error?.name === "SpendCeilingError") return stop("spend_ceiling");
        report.failed.push({ id: item.content_item_id, title: item.title.slice(0, 80), error: (error?.message ?? String(err)).slice(0, 200) });
      }
      if ((report.done + report.failed.length) % 50 === 0) say(`${report.done} enriched, $${report.spend_usd.toFixed(3)} spent, ${report.judge_calls} Jev calls`);
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, opts.concurrency ?? 8) }, worker));
  report.spend_usd = await runSpend(db, correlation_id);

  db.insert(workflow_events)
    .values({
      correlation_id,
      event_type: "content.import_completed",
      actor_type: "system",
      actor_id: "retrieve.enrichLibrary",
      metadata: { source: "enrichment", ...report, failed: report.failed.length },
    })
    .run();
  return report;
}
