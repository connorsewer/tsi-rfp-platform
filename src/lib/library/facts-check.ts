import { createHash, randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { content_items, facts_registry, type GovernanceFlag } from "@/lib/domain/schema";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import { certificationCheck } from "@/lib/governance/certifications";
import { effectiveFacts, extractNumbers, numberCheck, type FactCandidate } from "@/lib/governance/numbers";
import { rawClient } from "@/lib/retrieve/fts";

/**
 * D-051. The library's facts, read against the canonical-facts registry the same way a draft is
 * (WO-governance items 1 and 2), so a wrong figure or certification is flagged on the answer
 * before it reaches a bid. Only what needs a person is kept: a number that contradicts the
 * registry (red), a certification claim that may not be made (blocked), and one that Compliance
 * has to confirm or that names an older version (amber). "Not in the registry yet" is the state
 * of most numbers in an answer library, so it is counted, not flagged.
 *
 * Stored as `metadata.facts_check` with the text it was read from; resumable within a Jev cap.
 */

export interface FactsCheckMark {
  /** Hash of the answer text the flags were read from. */
  text_hash: string;
  at: string;
  flags: GovernanceFlag[];
  /** Numbers the registry doesn't hold, or that no registry fact's words sit next to. Counted only. */
  unregistered: number;
  /** FACTS_CHECK_RULES when this was read. */
  rules?: number;
}

export interface FactsCheckReport {
  correlation_id: string;
  considered: number;
  checked: number;
  already: number;
  /** Unchanged text read again under newer rules, without Jev. */
  refiltered: number;
  flagged: number;
  red: number;
  blocked: number;
  amber: number;
  judge_calls: number;
  stopped: null | "judge_cap";
  fallback: boolean;
}

const ANSWER_TYPES = ["atomic_answer", "past_response_example"] as const;
const SKIP_TRUST = new Set(["rejected", "archived", "superseded"]);

const parse = (v: unknown): unknown => (typeof v === "string" ? JSON.parse(v || "null") : v);
export const textHash = (text: string) => createHash("sha256").update(text, "utf8").digest("hex").slice(0, 32);

/** Words a sentence uses when it states a registry fact in other words than its label. */
const SYNONYMS: Record<string, string[]> = {
  headcount: ["employees", "employee", "workforce", "team members"],
  sites: ["offices", "locations", "centers", "centres", "facilities", "sites"],
  agents: ["agents", "representatives", "collectors", "seats"],
  receivables: ["receivables", "under management"],
  recovered: ["recovered", "recoveries"],
  revenue: ["revenue", "revenues"],
  attorney: ["attorneys", "attorney", "law firms"],
};
/** Label words too common in answers to say a sentence states that fact. */
const LABEL_STOP = new Set(["company", "operational", "scale", "annual", "macro", "monthly", "network", "partner", "data", "sets", "cost", "time", "payment", "appeal", "debt", "reduction", "healthcare", "outstanding", "epic", "penetration", "denial", "retail", "managed"]);

/** Keywords for each numeric registry fact: its label's words, its unit, and their synonyms. */
export function factKeywords(facts: FactCandidate[]): string[] {
  const out = new Set<string>();
  for (const f of facts) {
    if (f.fact.value_number === null) continue;
    const words = `${f.label} ${f.fact.unit ?? ""}`.toLowerCase().split(/[^a-z]+/).filter((w) => w.length > 3 && !LABEL_STOP.has(w));
    for (const w of words) {
      out.add(w);
      for (const s of SYNONYMS[w] ?? []) out.add(s);
    }
  }
  return [...out];
}

/**
 * The sentences worth a Jev call: they state a number and use a registry fact's words. An answer
 * library holds thousands of numbers (hours, days, percentages of one client's portfolio) that
 * no registry row covers; asking Jev about each would cost ten thousand calls to learn that.
 */
export function factSentences(text: string, keywords: string[]): string {
  const re = new RegExp(`\\b(?:${keywords.map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})\\b`, "i");
  return (text.match(/[^.!?\n]+(?:[.!?](?=\s|$)|$)?/g) ?? []).filter((s) => /\d/.test(s) && re.test(s)).join("\n");
}

function certificationsRow(db: Db): string | undefined {
  const rows = db.select().from(facts_registry).where(eq(facts_registry.label, "Certifications")).all();
  return (rows.find((r) => r.source === "demo_overlay") ?? rows[0])?.value_text;
}

/** Bumped when the rules below change, so a rerun re-filters without asking Jev again. */
export const FACTS_CHECK_RULES = 2;
/** Jev's match between a number and a registry fact has to be this sure before a figure is flagged. */
export const RED_MIN = 0.85;
/** The number a flag is about: the detail opens with it in quotes. */
const mentionOf = (f: GovernanceFlag) => /^"([^"]+)"/.exec(f.detail)?.[1]?.trim() ?? "";
/** "2020", "2023, TSI": a year is when something happened, never a count. */
const isYear = (m: string) => /^(?:19|20)\d{2}\b(?![,.]\d)/.test(m);

/**
 * The flags a person has to look at. A figure the registry disagrees with counts only when Jev
 * was sure which fact it states and it isn't a year: a trial over the library found most
 * low-confidence reds were years or one office's headcount read as the company's.
 */
export function keptFlags(flags: GovernanceFlag[]): GovernanceFlag[] {
  return flags.filter(
    (f) =>
      (f.verdict === "red" && !isYear(mentionOf(f)) && (f.probability === undefined || f.probability >= RED_MIN)) ||
      f.verdict === "blocked" ||
      (f.kind === "d3_certification" && f.verdict === "amber"),
  );
}

export async function checkLibraryFacts(
  db: Db,
  gateway: Pick<AiGateway, "judge"> | null,
  opts: { maxJudgeCalls?: number; concurrency?: number; now?: Date; onProgress?: (m: string) => void } = {},
): Promise<FactsCheckReport> {
  const correlation_id = randomUUID();
  const now = (opts.now ?? new Date()).toISOString();
  const maxJudge = opts.maxJudgeCalls ?? 3_000;
  const report: FactsCheckReport = { correlation_id, considered: 0, checked: 0, already: 0, refiltered: 0, flagged: 0, red: 0, blocked: 0, amber: 0, judge_calls: 0, stopped: null, fallback: false };
  const row = certificationsRow(db);
  const keywords = factKeywords(effectiveFacts(db.select().from(facts_registry).all()));

  const rows = db
    .select({ id: content_items.content_item_id, body: content_items.content_text_or_reference, trust: content_items.trust_status, usage: content_items.usage_count, meta: content_items.metadata })
    .from(content_items)
    .where(inArray(content_items.content_type, [...ANSWER_TYPES]))
    .all()
    .filter((r) => !SKIP_TRUST.has(r.trust))
    .sort((a, b) => (b.usage ?? 0) - (a.usage ?? 0));
  report.considered = rows.length;

  // Without a judge, numberCheck's exact-match fallback: a red only when the value itself differs.
  const noJudge: Pick<AiGateway, "judge"> = {
    judge: async () => {
      throw new Error("No judge this run.");
    },
  };
  const update = rawClient(db).prepare("UPDATE content_items SET metadata = ? WHERE content_item_id = ?");

  const record = (id: string, meta: Record<string, unknown>, mark: FactsCheckMark) => {
    update.run(JSON.stringify({ ...meta, facts_check: mark }), id);
    if (mark.flags.length) report.flagged++;
    for (const f of mark.flags) {
      if (f.verdict === "red") report.red++;
      else if (f.verdict === "blocked") report.blocked++;
      else report.amber++;
    }
  };

  let next = 0;
  const worker = async () => {
    while (next < rows.length) {
      const r = rows[next++];
      const meta = (parse(r.meta) ?? {}) as Record<string, unknown>;
      const body = r.body ?? "";
      const hash = textHash(body);
      const prev = meta.facts_check as FactsCheckMark | undefined;
      if (prev?.text_hash === hash && prev.rules === FACTS_CHECK_RULES) {
        report.already++;
        continue;
      }
      if (prev?.text_hash === hash) {
        // Same text, older rules: the certification check is free to rerun, and the stored number
        // flags are filtered again. No Jev call.
        const flags = keptFlags([...certificationCheck(body, row), ...prev.flags.filter((f) => f.kind === "number_check")]);
        record(r.id, meta, { ...prev, flags, rules: FACTS_CHECK_RULES });
        report.refiltered++;
        continue;
      }
      if (gateway && report.judge_calls >= maxJudge) {
        report.stopped = "judge_cap";
        return;
      }
      const certs = certificationCheck(body, row);
      const numbers = await numberCheck(db, (gateway ?? noJudge) as AiGateway, factSentences(body, keywords), correlation_id);
      report.judge_calls += numbers.calls;
      if (numbers.fallback && gateway) report.fallback = true;
      const all = [...certs, ...numbers.flags];
      const flags = keptFlags(all);
      const mark: FactsCheckMark = {
        text_hash: hash,
        at: now,
        flags,
        unregistered: extractNumbers(body).length - numbers.flags.filter((f) => f.verdict !== "amber").length,
        rules: FACTS_CHECK_RULES,
      };
      record(r.id, meta, mark);
      report.checked++;
      if (report.checked % 200 === 0) opts.onProgress?.(`${report.checked} checked, ${report.flagged} flagged, ${report.judge_calls} Jev calls`);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, opts.concurrency ?? 6) }, worker));
  return report;
}
