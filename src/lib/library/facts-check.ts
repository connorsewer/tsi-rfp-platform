import { randomUUID } from "node:crypto";
import { textHash32 } from "@/lib/text/hash";
import { inArray } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { content_items, type GovernanceFlag } from "@/lib/domain/schema";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import { certificationCheck } from "@/lib/governance/certifications";
import { extractNumbers, numberCheck } from "@/lib/governance/numbers";
import { factsFor, REGISTRY_SUBJECT, subjectOfEntry, type FactCandidate, type FactRow, type FactSubject } from "@/lib/facts/resolve";
import { certificationsFor } from "@/lib/governance/certifications-fact";
import { rawClient } from "@/lib/retrieve/fts";
import { linksFromFlags, writeLinks, type FactLink } from "./fact-links";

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
  rules?: number;
  /** D-085: every figure the read matched to a registry fact, agreeing ones too (fact-links.ts). */
  links?: FactLink[];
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
  stopped: null | "judge_cap" | "judge_unavailable";
  fallback: boolean;
}

const ANSWER_TYPES = ["atomic_answer", "past_response_example"] as const;

const parse = (v: unknown): unknown => (typeof v === "string" ? JSON.parse(v || "null") : v);
export const textHash = textHash32;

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
function factKeywords(facts: FactCandidate[]): string[] {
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
function factSentences(text: string, keywords: string[]): string {
  const re = new RegExp(`\\b(?:${keywords.map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})\\b`, "i");
  return (text.match(/[^.!?\n]+(?:[.!?](?=\s|$)|$)?/g) ?? []).filter((s) => /\d/.test(s) && re.test(s)).join("\n");
}

export { FACTS_CHECK_RULES, keptFlags } from "./facts-flags";
import { FACTS_CHECK_RULES, keptFlags } from "./facts-flags";
import { isRetired } from "@/lib/domain/trust-sets";

export async function checkLibraryFacts(
  db: Db,
  gateway: Pick<AiGateway, "judge"> | null,
  opts: { maxJudgeCalls?: number; concurrency?: number; now?: Date; onProgress?: (m: string) => void } = {},
): Promise<FactsCheckReport> {
  const correlation_id = randomUUID();
  const now = (opts.now ?? new Date()).toISOString();
  const maxJudge = opts.maxJudgeCalls ?? 3_000;
  const report: FactsCheckReport = { correlation_id, considered: 0, checked: 0, already: 0, refiltered: 0, flagged: 0, red: 0, blocked: 0, amber: 0, judge_calls: 0, stopped: null, fallback: false };
  // Which sentences are worth a read comes from the facts' words, the same for every company.
  const keywords = factKeywords(factsFor(db, REGISTRY_SUBJECT));
  // D-547: each entry is read for its own subject (TSI, or the one company it is about); the certifications per company.
  const certs = new Map<string | null, FactRow | undefined>();
  const certFor = (subject: FactSubject) => {
    if (!certs.has(subject.company)) certs.set(subject.company, certificationsFor(db, subject));
    return certs.get(subject.company);
  };

  const rows = db
    .select({ id: content_items.content_item_id, body: content_items.content_text_or_reference, hash: content_items.content_hash, trust: content_items.trust_status, usage: content_items.usage_count, meta: content_items.metadata, tags: content_items.line_of_business_tags })
    .from(content_items)
    .where(inArray(content_items.content_type, [...ANSWER_TYPES]))
    .all()
    .filter((r) => !isRetired(r.trust))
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
      const subject = subjectOfEntry(r.tags);
      const certFact = certFor(subject);
      const row = certFact?.value_text;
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
      const certClaims = certificationCheck(body, row);
      const numbers = await numberCheck(db, (gateway ?? noJudge) as AiGateway, factSentences(body, keywords), correlation_id, subject, "library_facts");
      report.judge_calls += numbers.calls;
      if (numbers.fallback && gateway) {
        // Jev stopped answering (often the day's limit). Nothing is stamped, so the next
        // run reads this entry with Jev instead of skipping it as checked by value only (D-096).
        report.fallback = true;
        report.stopped = "judge_unavailable";
        return;
      }
      const all = [...certClaims, ...numbers.flags];
      const flags = keptFlags(all);
      const links = linksFromFlags(numbers.flags, undefined);
      const mark: FactsCheckMark = {
        text_hash: hash,
        at: now,
        flags,
        unregistered: extractNumbers(body).length - numbers.flags.filter((f) => f.verdict !== "amber").length,
        rules: FACTS_CHECK_RULES,
        links,
      };
      record(r.id, meta, mark);
      writeLinks(db, r.id, r.hash, [...links, ...linksFromFlags(certClaims, certFact?.fact_id)]);
      report.checked++;
      if (report.checked % 200 === 0) opts.onProgress?.(`${report.checked} checked, ${report.flagged} flagged, ${report.judge_calls} the fact checker calls`);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, opts.concurrency ?? 6) }, worker));
  return report;
}
