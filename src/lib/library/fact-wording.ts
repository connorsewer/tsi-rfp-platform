import { and, eq, inArray, notInArray, sql } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { content_items, content_item_versions, facts_registry, people, workflow_events } from "@/lib/domain/schema";
import { RETIRED_TRUST } from "@/lib/domain/trust-sets";
import { COMPANY_VALUE, effectiveFacts, FACT_COMPANIES, forSubject, isCompanyValue, subjectOfEntry, type FactCandidate } from "@/lib/facts/resolve";
import { factStewardship } from "@/lib/facts/stewardship";
import { actorName } from "@/lib/shell/people";
import { certificationCheck } from "@/lib/governance/certifications";
import { certificationSetOf, certificationsFact, readCertificationRows } from "@/lib/governance/certifications-fact";
import { positionOf, type CertificationSet } from "@/lib/governance/certification-set";
import { newBatchId } from "./bulk";
import { editContentItem } from "./edit";
import { fixFacts } from "./fact-fix";
import { sentBefore } from "./sent-before";

/**
 * D-379. Library answers whose wording the Facts list contradicts, and the fixed wording, from fixed
 * rules only. Each rule rests on one fact's value: when the fact changes, so does what the rule
 * writes, and when the fact is missing, the rule does nothing. No model writes these sentences.
 * Signet does not draft new sentences about certifications, numbers, insurance or contract
 * terms; a sentence no rule can fix is listed for an expert and left as it is.
 *
 * Applying is a person's act: each chosen answer gets its next version through `editContentItem`,
 * so an approved answer goes back to review, and Undo puts back the words of every answer
 * nobody has edited since.
 */

export type WordingRule = "soc_report" | "pci_dss" | "iso_hitrust_removed" | "years_to_since";

export const RULE_NAMES: Record<WordingRule, string> = {
  soc_report: "SOC and SSAE audits are reports, not certifications",
  pci_dss: "PCI DSS spelled as the Facts list spells it",
  iso_hitrust_removed: "A certification the Facts list does not name comes out",
  years_to_since: "Years in business become the founding year",
};

export interface WordingChange {
  rule: WordingRule;
  before: string;
  /** Empty when the sentence came out. */
  after: string;
}

export interface WordingItem {
  id: string;
  title: string;
  /** Responsive's count of times it was used. */
  usage_count: number | null;
  version: number;
  trust_status: string;
  /** Applying a change ends Sent before until the new words are sent again. */
  sent_before: boolean;
  body_after: string;
  changes: WordingChange[];
}

export interface WordingGroup {
  fact_id: string;
  label: string;
  value: string;
  /** Who keeps the fact true, and when a person last said it holds. */
  owner: string | null;
  /** Who last confirmed the fact on Facts, and when: the rules rest on that word. */
  confirmed_by: string | null;
  checked_at: string | null;
  items: WordingItem[];
  /** Sentences that still contradict the fact and no rule can fix: for an expert. */
  left: Array<{ id: string; title: string; sentence: string }>;
}

export interface WordingPreview {
  groups: WordingGroup[];
  /** Answers with at least one change. */
  answers: number;
}

type Fact = typeof facts_registry.$inferSelect;
type Entry = { id: string; title: string; body: string; version: number; trust_status: string; usage_count: number | null; tags?: string[] };

const YEAR = /\b(1[89]\d\d|20\d\d)\b/;
const FOUNDED = /\b(?:founded|founding|established|in business since)\b/i;
const CANADA = /\bcanad/i;

// One SOC or SSAE audit as the library writes it: "SSAE 18 Type 2 SOC 2", "SSAE16 SOC 1 Type 2", "SOC 2 Type II".
const AUDIT = String.raw`(?:SSAE[\s-]?1[68][\s-]+)?(?:Type[\s-]+(?:2|II)[\s-]+)?SOC[\s-]?[123](?:[\s-]+Type[\s-]+(?:1|2|I|II))?`;
const AUDITS = String.raw`${AUDIT}(?:\s*(?:,\s*and|,|and|&)\s*${AUDIT})*(?:\s*[-–]\s*ISAE[\s-]?3000)?`;
const several = (list: string) => /\b(?:and|&)\b|,/.test(list);
const article = (list: string) => (/^SSAE/i.test(list) ? "an" : "a");

function socReport(sentence: string): string {
  return (
    sentence
      // "a certified SSAE 18 Type 2 SOC 1 and SOC 2 service provider" -> "a service provider with SSAE 18 Type 2 SOC 1 and SOC 2 reports"
      .replace(new RegExp(String.raw`\bcertified\s+(${AUDITS})\s+((?:service\s+)?(?:provider|organization|company|vendor))\b`, "gi"), (_m, list: string, noun: string) => (several(list) ? `${noun} with ${list} reports` : `${noun} with ${article(list)} ${list} report`))
      // "TSI is SSAE 18 Type 2 SOC 2 - ISAE 3000 certified" -> "TSI has an SSAE 18 Type 2 SOC 2 - ISAE 3000 report"
      .replace(new RegExp(String.raw`\b(is|are)\s+(${AUDITS})\s+certified\b`, "gi"), (_m, verb: string, list: string) => {
        const has = verb.toLowerCase() === "is" ? "has" : "have";
        return several(list) ? `${has} ${list} reports` : `${has} ${article(list)} ${list} report`;
      })
      // "SOC 2 Type II and SSAE16 SOC 1 Type II certifications" -> "... reports"
      .replace(new RegExp(String.raw`\b(${AUDITS})\s+(certifications?)\b`, "gi"), (_m, list: string, word: string) => `${list} ${/s$/i.test(word) ? "reports" : "report"}`)
  );
}

const pciDss = (sentence: string) => sentence.replace(/\bPCI[\s-]?DDS\b/g, "PCI DSS");

/** "has been in business for over 54 years" -> "has been in business since 1970". Null when the sentence names another founding year. */
function sinceYear(sentence: string, year: string): string | null {
  const named = /\b(?:founded|established)\s+in\s+(\d{4})\b/i.exec(sentence)?.[1];
  if (named && named !== year) return null;
  const out = sentence.replace(/\b(ha(?:s|ve)\s+been\s+(?:in\s+business|operating|in\s+operation))\s+for\s+(?:over\s+|more\s+than\s+|nearly\s+|almost\s+|about\s+)?(?:[a-z]+(?:-[a-z]+)?\s+\(\d+\)|\d+\+?)\s+years\b/gi, (_m, head: string) => `${head} since ${year}`);
  if (out === sentence) return out;
  // "Founded in 1970, TSI has been in business since 1970." says the year twice.
  return out.replace(/^(?:founded|established)\s+in\s+\d{4},\s+(\S)/i, (_m, c: string) => c.toUpperCase());
}

const STALE_YEARS = /\b(?:over\s+|more\s+than\s+|nearly\s+|almost\s+)?\d+\+?\s+years\s+(?:in\s+business|of\s+(?:experience|service|operation))|\bin\s+business\s+for\s+(?:over\s+|more\s+than\s+)?(?:[a-z]+(?:-[a-z]+)?\s+\(\d+\)|\d+\+?)\s+years\b/i;

/** Sentences with the space after them, so joining them back gives the same text. */
const pieces = (line: string) => line.match(/[^.!?]+(?:[.!?]+|$)\s*/g) ?? [line];

/** Runs `fix` on every sentence; collects changes and the sentences `stillWrong` says no rule fixed. */
function bySentence(body: string, fix: (s: string) => Array<{ rule: WordingRule; after: string }>, stillWrong: (s: string) => boolean) {
  const changes: WordingChange[] = [];
  const left: string[] = [];
  const out = body
    .split("\n")
    .map((line) =>
      pieces(line)
        .map((piece) => {
          const trail = /\s*$/.exec(piece)![0];
          const sentence = piece.slice(0, piece.length - trail.length);
          let now = sentence;
          for (const step of fix(now)) {
            if (step.after === now) continue;
            changes.push({ rule: step.rule, before: now.trim(), after: step.after.trim() });
            now = step.after;
          }
          if (now.trim() && stillWrong(now)) left.push(now.trim());
          return now + trail;
        })
        .join(""),
    )
    .join("\n");
  return { body: out, changes, left };
}

interface RuleSet {
  fact: Fact;
  applies: (e: Entry) => boolean;
  run: (body: string, e: Entry) => { body: string; changes: WordingChange[]; left: string[] };
}

/**
 * The certification rules that rest on `fact`: with the old list, all three rest on it; with one fact
 * per standard (D-553), the SOC wording rests on the SOC 2 fact, the PCI DSS spelling on the PCI DSS
 * fact, and taking out ISO 27001 and HITRUST claims on the ISO 27001 fact (with HITRUST's confirmed too).
 */
function certificationRules(fact: Fact, set: CertificationSet, on: { soc: boolean; pci: boolean; isoHitrust: boolean; left: boolean }): RuleSet {
  const namesIsoOrHitrust = !on.isoHitrust;
  const namesPciDss = on.pci;
  return {
    fact,
    applies: () => true,
    run: (body) => {
      const first = bySentence(
        body,
        (s) => {
          const soc = socReport(s);
          const socNow = on.soc ? soc : s;
          return [
            { rule: "soc_report" as const, after: socNow },
            { rule: "pci_dss" as const, after: namesPciDss ? pciDss(socNow) : socNow },
          ];
        },
        () => false,
      );
      // ISO 27001 and HITRUST come out only when the Facts list does not name them.
      let text = first.body;
      const changes = [...first.changes];
      if (!namesIsoOrHitrust) {
        const fixed = fixFacts(text, set);
        text = fixed.changes.length ? fixed.body : text;
        changes.push(...fixed.changes.map((c) => ({ rule: c.rule === "soc2_wording" ? ("soc_report" as const) : ("iso_hitrust_removed" as const), before: c.before, after: c.after })));
      }
      const left = on.left ? pieces(text).map((p) => p.trim()).filter((s) => s && certificationCheck(s, set).some((f) => f.verdict === "blocked")) : [];
      return { body: text, changes, left };
    },
  };
}

/**
 * The founding-year facts: "1970" on its own, "1970 (TSI) · 1964 (TSI Canada)" as one value, or a fact of its own
 * for TSI Canada. The year is chosen sentence by sentence, from the sentence's subject: "TSI Canada ..." takes TSI
 * Canada's year and "TSI ..." takes TSI's, whatever else the sentence names. "We ..." takes TSI Canada's year in an
 * answer whose question names TSI Canada, TSI's in an answer that never names Canada, and goes to an expert
 * otherwise. Any other subject, or a year the facts do not hold, goes to an expert.
 */
function foundedRules(facts: Fact[]): RuleSet[] {
  const years: { tsi?: string; canada?: string } = {};
  const founded = facts.filter((f) => FOUNDED.test(f.label) && YEAR.test(f.value_text));
  for (const fact of founded)
    for (const part of fact.value_text.split(/[·;|]/)) {
      const year = YEAR.exec(part)?.[1];
      if (!year) continue;
      if (CANADA.test(part) || CANADA.test(fact.label)) years.canada ??= year;
      else years.tsi ??= year;
    }
  if (!founded.length) return [];
  const yearFor = (sentence: string, e: Entry): string | undefined => {
    const subject = /^\s*(?:(?:founded|established)\s+in\s+\d{4},\s*)?(TSI\s+Canada|TSI|Transworld\s+Systems(?:\s+Inc\.?)?|We|Our\s+(?:company|organization|firm))\s+ha(?:s|ve)\s+been\b/i.exec(sentence)?.[1];
    if (!subject) return undefined;
    if (/^TSI\s+Canada$/i.test(subject)) return years.canada;
    if (/^(?:TSI|Transworld)/i.test(subject)) return years.tsi;
    if (/\bTSI\s+Canada\b/i.test(e.title)) return years.canada;
    return CANADA.test(`${e.title} ${e.body}`) ? undefined : years.tsi;
  };
  return [
    {
      fact: founded.find((f) => !CANADA.test(f.label)) ?? founded[0],
      // D-547: the years are TSI's and TSI Canada's. A DebtNext or VetVantage answer is not given either.
      applies: (e) => { const c = subjectOfEntry(e.tags).company; return !c || c === "TSI_CANADA"; },
      run: (body, e) =>
        bySentence(
          body,
          (s) => {
            const year = yearFor(s, e);
            const after = year ? sinceYear(s, year) : null;
            return after === null ? [] : [{ rule: "years_to_since" as const, after }];
          },
          (s) => STALE_YEARS.test(s),
        ),
    },
  ];
}

/**
 * D-547: TSI Canada's own founding year, kept as the company's value of a founding fact, reads to the rules as a
 * row whose label names TSI Canada, so it comes before a year written into TSI's row ("1970 (TSI) · 1964 (TSI Canada)").
 */
function canadaFounded(db: Db, all: Fact[], registry: FactCandidate[]): Fact[] {
  const founding = new Set(all.filter((f) => FOUNDED.test(f.label)).map((f) => f.fact_id));
  return forSubject(db, registry.filter((c) => founding.has(c.fact.fact_id)), { rfp_id: null, company: "TSI_CANADA", line: null })
    .filter((c) => founding.has(c.fact.fact_id) && c.fact.source === `${COMPANY_VALUE}TSI_CANADA`)
    .map((c) => ({ ...all.find((f) => f.fact_id === c.fact.fact_id)!, label: `${c.label} (TSI Canada)`, value_text: c.fact.value_text }));
}

/** Only a fact a person has confirmed on Facts gives its rules: the new words rest on it. */
function ruleSets(db: Db): RuleSet[] {
  const steward = factStewardship(db);
  const all = db.select().from(facts_registry).all();
  const confirmed = (f: Fact) => !!steward.get(f.fact_id)?.checked_by;
  // The certification rules rest on TSI's facts. D-547: a company that keeps its own value for a certification fact is not reworded to TSI's.
  const registry = effectiveFacts(all);
  const list = certificationsFact(all);
  const certIds = new Set([...readCertificationRows(db).map((r) => r.fact_id), ...(list ? [list.fact_id] : [])]);
  const certFacts = registry.filter((c) => certIds.has(c.fact.fact_id));
  const ownCerts = new Set(FACT_COMPANIES.filter((company) => forSubject(db, certFacts, { rfp_id: null, company, line: null }).some(isCompanyValue)));
  const tsiCerts = (e: Entry) => {
    const c = subjectOfEntry(e.tags).company;
    return !c || !ownCerts.has(c);
  };
  const certRules = certificationRuleSets(db, all, confirmed).map((s) => ({ ...s, applies: (e: Entry) => s.applies(e) && tsiCerts(e) }));
  return [...certRules, ...foundedRules([...canadaFounded(db, all, registry), ...all].filter(confirmed))];
}

/** Each certification rule rests on the fact the check reads for it, and only once a person confirmed that fact. */
function certificationRuleSets(db: Db, all: Fact[], confirmed: (f: Fact) => boolean): RuleSet[] {
  const rows = readCertificationRows(db);
  const set = certificationSetOf(all, rows);
  const notHeld = (key: string) => positionOf(set, key)?.status !== "held";
  const isoHitrust = notHeld("iso_27001") && notHeld("hitrust");
  const byId = new Map(all.map((f) => [f.fact_id, f] as const));
  const perStandard = rows.filter((r) => byId.has(r.fact_id));
  if (!perStandard.length) {
    const list = certificationsFact(all);
    return list && confirmed(list) ? [certificationRules(list, set, { soc: true, pci: positionOf(set, "pci_dss")?.status === "held", isoHitrust, left: true })] : [];
  }
  const factFor = (key: string) => {
    const id = perStandard.find((r) => r.standard === key)?.fact_id;
    const fact = id ? byId.get(id) : undefined;
    return fact && confirmed(fact) ? fact : undefined;
  };
  const out: RuleSet[] = [];
  const soc = factFor("soc_2");
  if (soc) out.push(certificationRules(soc, set, { soc: true, pci: false, isoHitrust: false, left: false }));
  const pci = factFor("pci_dss");
  if (pci && positionOf(set, "pci_dss")?.status === "held") out.push(certificationRules(pci, set, { soc: false, pci: true, isoHitrust: false, left: false }));
  const iso = factFor("iso_27001");
  if (iso && factFor("hitrust") && isoHitrust) out.push(certificationRules(iso, set, { soc: false, pci: false, isoHitrust: true, left: true }));
  return out;
}

function entries(db: Db, ids?: readonly string[]): Entry[] {
  return db
    .select({ id: content_items.content_item_id, title: content_items.title, body: content_items.content_text_or_reference, version: content_items.version, trust_status: content_items.trust_status, usage_count: content_items.usage_count, tags: content_items.line_of_business_tags })
    .from(content_items)
    .where(and(notInArray(content_items.trust_status, [...RETIRED_TRUST]), sql`${content_items.origin} <> 'document_library'`, ids ? inArray(content_items.content_item_id, [...ids]) : undefined))
    .all();
}

/** What each rule would change, grouped by the fact it rests on. Reads only; no model is asked. */
export function previewFactWording(db: Db, opts: { ids?: readonly string[] } = {}): WordingPreview {
  const sets = ruleSets(db);
  if (!sets.length) return { groups: [], answers: 0 };
  const steward = factStewardship(db);
  const confirmers = [...new Set([...steward.values()].map((s) => s.checked_by).filter((x): x is string => !!x))];
  const names = new Map(confirmers.length ? db.select({ id: people.person_id, name: people.name }).from(people).where(inArray(people.person_id, confirmers)).all().map((p) => [p.id, p.name] as const) : []);
  const rows = entries(db, opts.ids);
  const groups: WordingGroup[] = [];
  const changed = new Set<string>();
  const items: Array<{ group: WordingGroup; entry: Entry; body: string; changes: WordingChange[] }> = [];
  // A fact with several rules (a founding year for TSI and one for TSI Canada) is one group.
  const byFact = new Map<string, WordingGroup>();
  for (const set of sets) {
    const s = steward.get(set.fact.fact_id);
    let group = byFact.get(set.fact.fact_id);
    if (!group) {
      group = { fact_id: set.fact.fact_id, label: set.fact.label, value: set.fact.value_text, owner: s?.owner?.name ?? null, confirmed_by: s?.checked_by ? actorName(s.checked_by, names) : null, checked_at: s?.checked_at ?? null, items: [], left: [] };
      byFact.set(set.fact.fact_id, group);
      groups.push(group);
    }
    for (const e of rows) {
      if (!set.applies(e)) continue;
      const r = set.run(e.body, e);
      if (r.changes.length) items.push({ group, entry: e, body: r.body, changes: r.changes });
      for (const sentence of r.left) group.left.push({ id: e.id, title: e.title, sentence });
    }
  }
  const proven = sentBefore(db, { ids: items.map((i) => i.entry.id) });
  for (const i of items) {
    changed.add(i.entry.id);
    i.group.items.push({ id: i.entry.id, title: i.entry.title, usage_count: i.entry.usage_count, version: i.entry.version, trust_status: i.entry.trust_status, sent_before: proven.has(i.entry.id), body_after: i.body, changes: i.changes });
  }
  return { groups: groups.filter((g) => g.items.length || g.left.length), answers: changed.size };
}

/** One answer's words after every rule that applies to it, in the order the rules are listed. */
function fixedBody(sets: RuleSet[], e: Entry): { body: string; facts: string[] } {
  let body = e.body;
  const facts: string[] = [];
  for (const set of sets) {
    if (!set.applies({ ...e, body })) continue;
    const r = set.run(body, e);
    if (!r.changes.length) continue;
    body = r.body;
    facts.push(set.fact.label);
  }
  return { body: body.replace(/\n{3,}/g, "\n\n").trim(), facts };
}

export type ApplyWordingResult =
  | { ok: true; batch_id: string; changed: number; backToReview: number; stale: string[]; message: string }
  | { ok: false; message: string };

const answers = (k: number) => `${k.toLocaleString("en-US")} ${k === 1 ? "answer" : "answers"}`;

/**
 * A person applies the chosen changes. The words are worked out again here from the answer as it is
 * now, so an answer someone changed since the preview (a different version) is left alone.
 */
export function applyFactWording(db: Db, input: { items: Array<{ id: string; version: number }>; actor_id: string; reason?: string }): ApplyWordingResult {
  if (!input.actor_id.trim()) return { ok: false, message: "A person has to make this change." };
  if (!input.items.length) return { ok: false, message: "Select at least one answer." };
  const sets = ruleSets(db);
  const versions = new Map(input.items.map((i) => [i.id, i.version]));
  const batch_id = newBatchId();
  let changed = 0;
  let backToReview = 0;
  const stale: string[] = [];
  for (const e of entries(db, [...versions.keys()])) {
    if (e.version !== versions.get(e.id)) {
      stale.push(e.title);
      continue;
    }
    const { body, facts } = fixedBody(sets, e);
    if (body === e.body) continue;
    const note = `Matched the wording to the Facts list (${facts.join(", ")}).${input.reason?.trim() ? ` ${input.reason.trim()}` : ""}`;
    const result = editContentItem(db, { content_item_id: e.id, body, note, base_version: e.version, actor_id: input.actor_id, batch_id });
    if (!result.ok) {
      stale.push(e.title);
      continue;
    }
    changed += 1;
    if (result.demoted) backToReview += 1;
  }
  if (!changed) return { ok: false, message: stale.length ? "Every chosen answer changed since the preview. Open the changes again." : "Nothing changed." };
  return {
    ok: true,
    batch_id,
    changed,
    backToReview,
    stale,
    message: `Changed ${answers(changed)}.${backToReview ? ` ${answers(backToReview)} went back to review, since the approval covered the old words.` : ""}${stale.length ? ` ${answers(stale.length)} changed since the preview and were left alone.` : ""}`,
  };
}

export type UndoWordingResult = { ok: true; restored: number; skipped: string[]; message: string } | { ok: false; message: string };

/**
 * Puts back the words an Apply changed, as each answer's next version. An answer someone edited
 * after the Apply keeps its words. An answer that went back to review stays there: a person approves it again.
 */
export function undoFactWording(db: Db, input: { batch_id: string; actor_id: string }): UndoWordingResult {
  if (!input.actor_id.trim()) return { ok: false, message: "A person has to make this change." };
  const edits = db
    .select({ id: workflow_events.related_object_id, metadata: workflow_events.metadata })
    .from(workflow_events)
    .where(and(eq(workflow_events.event_type, "content.edited"), sql`json_extract(${workflow_events.metadata}, '$.batch_id') = ${input.batch_id}`))
    .all();
  if (!edits.length) return { ok: false, message: "There is nothing to undo for these changes." };
  const undoBatch = `undo-${input.batch_id}`;
  const done = db
    .select({ id: workflow_events.sequence })
    .from(workflow_events)
    .where(and(eq(workflow_events.event_type, "content.edited"), sql`json_extract(${workflow_events.metadata}, '$.batch_id') = ${undoBatch}`))
    .get();
  if (done) return { ok: false, message: "These changes were already undone." };
  let restored = 0;
  const skipped: string[] = [];
  for (const ev of edits) {
    const m = ev.metadata as { from_version?: number; version?: number };
    if (!ev.id || m.from_version === undefined || m.version === undefined) continue;
    const item = db.select().from(content_items).where(eq(content_items.content_item_id, ev.id)).get();
    if (!item) continue;
    if (item.version !== m.version) {
      skipped.push(item.title);
      continue;
    }
    const before = db
      .select()
      .from(content_item_versions)
      .where(and(eq(content_item_versions.content_item_id, ev.id), eq(content_item_versions.version, m.from_version)))
      .get();
    if (!before) {
      skipped.push(item.title);
      continue;
    }
    const r = editContentItem(db, { content_item_id: ev.id, title: before.title, body: before.body, base_version: item.version, actor_id: input.actor_id, note: "Undid the Facts list wording change.", batch_id: undoBatch });
    if (r.ok) restored += 1;
    else skipped.push(item.title);
  }
  return {
    ok: true,
    restored,
    skipped,
    message: `Put back the words of ${answers(restored)}.${skipped.length ? ` ${answers(skipped.length)} changed since and kept their words.` : ""}`,
  };
}

export type DiffPart = { text: string; kind: "same" | "del" | "ins" };

/** One sentence's change as one line: the words kept, the words taken out, and the words put in (longest common run of words). */
export function inlineDiff(before: string, after: string): DiffPart[] {
  const a = before.match(/\s+|[^\s]+/g) ?? [];
  const b = after.match(/\s+|[^\s]+/g) ?? [];
  const lcs: number[][] = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) lcs[i][j] = a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
  const out: DiffPart[] = [];
  const push = (text: string, kind: DiffPart["kind"]) => {
    const last = out.at(-1);
    if (last && last.kind === kind) last.text += text;
    else out.push({ text, kind });
  };
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      push(a[i++], "same");
      j++;
    } else if (i < a.length && (j === b.length || lcs[i + 1][j] >= lcs[i][j + 1])) push(a[i++], "del");
    else push(b[j++], "ins");
  }
  // "for over 54 years." -> "since 1970." reads as one change: a run of changes with only spaces kept between is one taken-out part and one put-in part.
  const merged: DiffPart[] = [];
  for (let k = 0; k < out.length; ) {
    if (out[k].kind === "same") {
      merged.push(out[k++]);
      continue;
    }
    let del = "";
    let ins = "";
    while (k < out.length && (out[k].kind !== "same" || (/^\s+$/.test(out[k].text) && out[k + 1] && out[k + 1].kind !== "same"))) {
      const part = out[k++];
      if (part.kind === "del") del += part.text;
      else if (part.kind === "ins") ins += part.text;
      else {
        del += part.text;
        ins += part.text;
      }
    }
    if (del) merged.push({ text: del.trimEnd(), kind: "del" });
    if (ins) merged.push({ text: ins.trimEnd(), kind: "ins" });
    const tail = (ins || del).match(/\s+$/)?.[0] ?? "";
    if (tail && out[k]) out[k] = { ...out[k], text: tail + out[k].text };
  }
  return merged;
}
