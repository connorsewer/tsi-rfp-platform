import { randomUUID } from "node:crypto";
import { desc, eq, notInArray, sql } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { LINE_OF_BUSINESS } from "@/lib/domain/enums";
import { ai_runs, content_items, workflow_events } from "@/lib/domain/schema";
import type { AiRunResult, JudgeQuestion, JudgeResult } from "@/lib/ai-gateway/contracts";
import type { LibraryItemSummarizerInput, LibraryItemSummaryOutputT } from "@/lib/ai-gateway/tasks";
import { shelfOf } from "@/lib/library/shelves";
import { CONTENT_DOMAIN_KEYWORDS } from "./domains";
import { ensureFts, indexContentItem, metadataTagText, tagText } from "./fts";
import { DOC_TYPES, DOC_TYPE_LABELS } from "./import/document-classify";

/**
 * The library tagging pass (D-020). Per item, one TypeSafe Jev judge call proposes a topic, a
 * line of business, an out-of-date flag and, for a file the filename rules couldn't place, a
 * document type; one AI-TASK-012 call on the fast tier writes a summary line and reads the
 * issuer and dates in a document. Results go to `metadata.enrichment`.
 *
 * What it changes: a topic at `TOPIC_ACCEPT` or above joins the item's tags; a document with
 * no date in its filename gets its review date from a date the text states. Nothing else is
 * applied, and trust status is never touched.
 *
 * Caps: `maxUsd` of OpenAI spend in this run (ai_runs under the run's correlation id) and
 * `maxJudgeCalls` Jev calls (TypeSafe returns no price). Resumable: an item enriched at its
 * current content hash is skipped, so a capped run picks up where it stopped. Most-used first.
 */

export const TOPIC_ACCEPT = 0.8;
export const OUT_OF_DATE_FLAG = 0.7;
/** At or above this an answer reads as written for one client: it ranks lower in drafting (D-027). */
export const CLIENT_SPECIFIC_FLAG = 0.7;
const TEXT_CHARS = 4_000;
const SKIP_TRUST = ["archived", "superseded", "rejected"] as const;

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
  out_of_date_probability: number | null;
  out_of_date: boolean;
  /** Answers only (D-027): Jev's probability that the answer is written for one client or contract. */
  client_specific_probability?: number | null;
  client_specific?: boolean;
  doc_type_suggestion: { value: string; probability: number } | null;
  judge_run_id: string | null;
  summary_run_id: string | null;
  judge_calibrated: boolean | null;
}

export interface EnrichDeps {
  judge: (state: Record<string, unknown>, questions: JudgeQuestion[], opts: { rfp_id: null; correlation_id: string }, db: Db) => Promise<JudgeResult>;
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
}

const TOPICS = Object.keys(CONTENT_DOMAIN_KEYWORDS);
const TOPIC_WORDS = (t: string) => `${t.replace(/_/g, " ")}: ${CONTENT_DOMAIN_KEYWORDS[t].slice(0, 6).join(", ")}`;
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

export function judgeQuestions(isUnplacedFile: boolean, isAnswer = false): JudgeQuestion[] {
  const qs: JudgeQuestion[] = [
    {
      kind: "choice",
      id: "topic",
      question: "Which subject area does this library item mainly answer questions about?",
      options: [...TOPICS, "none"],
      descriptions: { ...Object.fromEntries(TOPICS.map((t) => [t, TOPIC_WORDS(t)])), none: "none of these" },
    },
    {
      kind: "choice",
      id: "lob",
      question: "Which TSI line of business is this library item about?",
      options: [...LINE_OF_BUSINESS],
      descriptions: LOB_WORDS,
    },
    {
      kind: "noul",
      id: "out_of_date",
      question:
        "As of September 2026, does this text state something likely out of date: a year, count, figure, named person, certification or report period older than 2025?",
    },
  ];
  if (isAnswer) {
    qs.push({
      kind: "noul",
      id: "client_specific",
      question:
        "Is this answer written for one particular client, contract or RFP (it names that client, their program, their dates or terms), so it could not be reused as it stands for another client?",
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

function best(answer: JudgeResult["answers"][number] | undefined): { value: string; probability: number } | null {
  if (!answer || answer.kind !== "choice") return null;
  return { value: answer.choice, probability: answer.probabilities?.[answer.choice] ?? 0 };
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
  const maxUsd = opts.maxUsd ?? 3;
  const maxJudge = opts.maxJudgeCalls ?? 5_000;
  const say = (m: string) => opts.onProgress?.(m);
  const ctx = { rfp_id: null, correlation_id } as const;
  ensureFts(db);

  const rows = db
    .select()
    .from(content_items)
    .where(notInArray(content_items.trust_status, [...SKIP_TRUST]))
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
    const text = item.content_text_or_reference.slice(0, TEXT_CHARS);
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
      out_of_date_probability: null,
      out_of_date: false,
      doc_type_suggestion: null,
      judge_run_id: null,
      summary_run_id: null,
      judge_calibrated: null,
    };

    if (!opts.skipJudge) {
      report.judge_calls++;
      const isAnswer = item.content_type === "atomic_answer" || item.content_type === "past_response_example";
      const r = await deps.judge({ title: item.title, text, shelf }, judgeQuestions(isDoc && shelf === "documents", isAnswer), ctx, db);
      const byId = new Map(r.answers.map((a) => [a.id, a]));
      e.judge_run_id = r.ai_run_id;
      e.judge_calibrated = r.calibrated;
      e.topic_suggestion = best(byId.get("topic"));
      e.lob_suggestion = best(byId.get("lob"));
      e.doc_type_suggestion = best(byId.get("doc_type"));
      const ood = byId.get("out_of_date");
      e.out_of_date_probability = ood?.kind === "noul" ? ood.probability : null;
      e.out_of_date = (e.out_of_date_probability ?? 0) >= OUT_OF_DATE_FLAG;
      const cs = byId.get("client_specific");
      if (cs?.kind === "noul") {
        e.client_specific_probability = cs.probability;
        e.client_specific = cs.probability >= CLIENT_SPECIFIC_FLAG;
      }
      const t = e.topic_suggestion;
      if (t && t.value !== "none" && t.probability >= TOPIC_ACCEPT && !item.domain_tags.includes(t.value)) e.topics_added = [t.value];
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
        }
      }
    }

    const domain_tags = [...new Set([...item.domain_tags, ...e.topics_added])];
    // A date the file states sets the review date only when the filename carried none.
    const next_review_due_at = isDoc && !meta.valid_through && e.valid_through_read ? e.valid_through_read : item.next_review_due_at;
    if (next_review_due_at !== item.next_review_due_at) report.dates_read++;
    db.update(content_items)
      .set({ domain_tags, next_review_due_at, metadata: { ...meta, enrichment: e } })
      .where(eq(content_items.content_item_id, item.content_item_id))
      .run();
    if (e.topics_added.length || e.summary) {
      indexContentItem(db, {
        content_item_id: item.content_item_id,
        title: item.title,
        body: item.content_text_or_reference,
        // The source's own tag words stay indexed beside the summary.
        tags: tagText(metadataTagText({ ...meta, enrichment: e }), item.line_of_business_tags, domain_tags),
      });
    }
    report.topics_added += e.topics_added.length;
    if (e.out_of_date) report.out_of_date++;
    report.done++;
  }

  async function worker() {
    while (!report.stopped) {
      if (opts.limit !== undefined && next >= opts.limit) return stop("limit");
      if (!opts.skipJudge && next >= maxJudge) return stop("judge_cap");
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
