import { inArray } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import type { JudgeOptions, JudgeQuestion, JudgeResult } from "@/lib/ai-gateway/contracts";
import { readNoul } from "@/lib/ai-gateway/judge-read";
import { estimateInputTokens, jevCostUsd } from "@/lib/ai-gateway/spend";
import { content_items, library_company_reads } from "@/lib/domain/schema";
import { allowedIds } from "@/lib/retrieve/search";
import { plainText } from "@/lib/text/rich";
import { policy } from "@/config/policy";

/** Tokens Jev reads around each entry: the question and its framing. */
const JEV_FRAMING_TOKENS = 250;

/**
 * D-202. The shared library (entries tagged Other) was written by TSI, mostly about TSI's own
 * collection and servicing work. A DebtNext or VetVantage bid may draft from a shared entry only
 * once a read here finds it company-neutral: true whichever TSI company bids. Words that name TSI
 * settle it without a model; Jev reads the rest, once per entry at its words' hash. An entry with
 * no current read stays out of those bids, so nothing TSI-only reaches one before the pass runs.
 */

const TEXT_CHARS = 4_000;

/** TSI by name. A shared entry that names TSI speaks for TSI, so it is never neutral. */
const NAMES_TSI = /\bTSI\b|\bTransworld\b/i;

export const namesTsi = (title: string, text: string): boolean => NAMES_TSI.test(title) || NAMES_TSI.test(text);

export const COMPANY_NEUTRAL_QUESTION: JudgeQuestion = {
  kind: "noul",
  id: "company_neutral",
  question:
    "TSI is a group of companies: TSI does collections, billing and business process outsourcing; DebtNext sells receivables software; VetVantage serves veterans. Would everything this answer says be equally true if DebtNext or VetVantage gave it, with nothing in it about TSI's own collection, billing, call-centre or servicing work, staff, sites, systems, certifications, audits or reports?",
};

type Judge = (state: Record<string, unknown>, questions: JudgeQuestion[], opts: JudgeOptions, db: Db) => Promise<JudgeResult>;

/** Shared entries a read applies to: usable, tagged Other, carrying neither branded company's own tag. */
function sharedEntries(db: Db) {
  const ids = [...allowedIds(db, { lob: ["OTHER"], excludeLob: ["DEBTNEXT", "VETVANTAGE"], usableOnly: true })];
  if (!ids.length) return [];
  const rows = [];
  for (let i = 0; i < ids.length; i += 500) rows.push(...db.select().from(content_items).where(inArray(content_items.content_item_id, ids.slice(i, i + 500))).all());
  return rows.sort((a, b) => (b.usage_count ?? 0) - (a.usage_count ?? 0) || a.content_item_id.localeCompare(b.content_item_id));
}

function currentReads(db: Db): Map<string, string> {
  return new Map(db.select({ id: library_company_reads.content_item_id, hash: library_company_reads.content_hash }).from(library_company_reads).all().map((r) => [r.id, r.hash] as const));
}

function save(db: Db, row: typeof library_company_reads.$inferInsert): void {
  const { content_item_id, ...rest } = row;
  db.insert(library_company_reads)
    .values(row)
    .onConflictDoUpdate({ target: library_company_reads.content_item_id, set: { ...rest, read_at: new Date().toISOString() } })
    .run();
}

export interface CompanyScopeReport {
  /** Usable shared entries. */
  shared: number;
  /** Already read at their current words. */
  current: number;
  /** Settled by naming TSI, no model. */
  names_tsi: number;
  /** Asked of Jev (or, in an estimate, still to ask). */
  jev_reads: number;
  neutral: number;
  failed: number;
  /** Input tokens the Jev reads take, estimated from the words before a run. */
  est_tokens: number;
  est_usd: number;
  stopped: "max_reads" | null;
}

/**
 * Reads every shared entry without a current read. With no `judge` it saves nothing and reports
 * what a run would ask and cost.
 */
export async function readCompanyScope(
  db: Db,
  judge: Judge | null,
  opts: { maxReads?: number; concurrency?: number; correlation_id?: string; onProgress?: (line: string) => void } = {},
): Promise<CompanyScopeReport> {
  const entries = sharedEntries(db);
  const reads = currentReads(db);
  const report: CompanyScopeReport = { shared: entries.length, current: 0, names_tsi: 0, jev_reads: 0, neutral: 0, failed: 0, est_tokens: 0, est_usd: 0, stopped: null };
  const todo: Array<{ id: string; hash: string; title: string; text: string }> = [];
  for (const e of entries) {
    if (reads.get(e.content_item_id) === e.content_hash) {
      report.current++;
      continue;
    }
    const text = plainText(e.content_text_or_reference).slice(0, TEXT_CHARS);
    if (namesTsi(e.title, text)) {
      if (judge) save(db, { content_item_id: e.content_item_id, content_hash: e.content_hash, neutral: false, basis: "names_tsi", probability: null, ai_run_id: null });
      report.names_tsi++;
      continue;
    }
    todo.push({ id: e.content_item_id, hash: e.content_hash, title: e.title, text });
  }
  // About four characters a token, and the question and framing on every read.
  const tokens = todo.map((t) => estimateInputTokens(t.title + t.text) + JEV_FRAMING_TOKENS);
  report.est_tokens = tokens.reduce((n, t) => n + t, 0);
  // Priced read by read, the way each read is charged (jevCostUsd honours a set price per call or per token).
  report.est_usd = tokens.reduce((n, t) => n + jevCostUsd(t), 0);
  if (!judge) {
    report.jev_reads = todo.length;
    return report;
  }

  const max = opts.maxReads ?? todo.length;
  const queue = todo.slice(0, max);
  if (todo.length > max) report.stopped = "max_reads";
  const ctx: JudgeOptions = { rfp_id: null, correlation_id: opts.correlation_id ?? `company-scope-${Date.now()}`, feature: "library_tagging", cache: true };
  let next = 0;
  const worker = async () => {
    while (next < queue.length) {
      const t = queue[next++];
      try {
        const r = await judge({ title: t.title, text: t.text }, [COMPANY_NEUTRAL_QUESTION], ctx, db);
        const p = readNoul(r, COMPANY_NEUTRAL_QUESTION.id);
        report.jev_reads++;
        if (p === null) {
          report.failed++;
          continue;
        }
        const neutral = p >= policy.library.company_neutral_accept.value;
        if (neutral) report.neutral++;
        save(db, { content_item_id: t.id, content_hash: t.hash, neutral, basis: "jev", probability: p, ai_run_id: r.ai_run_id });
      } catch {
        // The judge logged it in ai_runs; the entry stays unread and out of branded bids.
        report.failed++;
      }
      if (report.jev_reads % 100 === 0) opts.onProgress?.(`${report.jev_reads} of ${queue.length} read, ${report.neutral} neutral`);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, opts.concurrency ?? 6) }, worker));
  return report;
}

/** How many shared entries a branded bid may draft from now. */
export function neutralSharedCount(db: Db): number {
  return allowedIds(db, { lob: ["OTHER"], excludeLob: ["DEBTNEXT", "VETVANTAGE"], sharedIfNeutral: true, usableOnly: true }).size;
}
