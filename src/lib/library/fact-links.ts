import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { textHash32 } from "@/lib/text/hash";
import type { Db } from "@/lib/domain/db";
import { facts_registry, settings, type GovernanceFlag } from "@/lib/domain/schema";
import { certificationCheck } from "@/lib/governance/certifications";
import { readCertificationRows } from "@/lib/governance/certifications-fact";
import { standardByKey } from "@/lib/governance/standards";
import { extractNumbers, flagFor, unregisteredFlag, type NumberMention } from "@/lib/governance/numbers";
import { effectiveFacts, factsFor, forSubject, isCompanyValue, keepsOwnCertifications, REGISTRY_SUBJECT, subjectOfEntry, type FactCandidate, type FactCompany, type FactRow } from "@/lib/facts/resolve";
import type { Entity } from "@/lib/domain/enums";
import { rawClient } from "@/lib/retrieve/fts";
import { keptFlags } from "./facts-flags";
import { answerLinks, certificationLinks, certificationRead, certificationReads, linksFromFlags, mentionOf, quoted, type CertificationRead, type FactLink, type StoredLinks } from "./fact-link-rules";
import { RETIRED_TRUST } from "@/lib/domain/trust-sets";
import { recordEvent } from "@/lib/domain/events";
import { backgroundRunFailed, backgroundRunWorked } from "@/lib/shell/background-health";
import { log } from "@/lib/log/logger";
import { putSetting } from "@/lib/settings/put";

/**
 * D-085. The registry as the single source of a fact. The facts check (facts-check.ts) already
 * reads each answer's figures and certification claims against the registry; this keeps what it
 * found as links, answer to fact (`fact_links`), agreeing or not. Two things use them:
 * - the Facts registry page says how many library answers state each fact and how many disagree;
 * - when an import changes a fact, every answer linked to it is read again against the new value
 *   at once, with no model call (the link already says which fact the words state), and its facts
 *   flags are replaced, so the Library's Facts filter and the approval check see the change.
 */

const ANSWER_TYPES = ["atomic_answer", "past_response_example"];

const textHashOf = textHash32;

export function writeLinks(db: Db, content_item_id: string, content_hash: string, links: FactLink[]): void {
  const client = rawClient(db);
  const at = new Date().toISOString();
  const insert = client.prepare(`INSERT OR REPLACE INTO fact_links (content_item_id, fact_id, mention, claim_text, verdict, content_hash, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`);
  client.transaction(() => {
    client.prepare(`DELETE FROM fact_links WHERE content_item_id = ?`).run(content_item_id);
    for (const l of links) insert.run(content_item_id, l.fact_id, l.mention, l.claim_text, l.verdict, content_hash, at);
  })();
}

function linksOf(db: Db, content_item_id: string): Array<FactLink & { content_hash: string }> {
  return rawClient(db).prepare(`SELECT fact_id, mention, claim_text, verdict, content_hash FROM fact_links WHERE content_item_id = ?`).all(content_item_id) as Array<FactLink & { content_hash: string }>;
}

interface Row {
  id: string;
  body: string;
  hash: string;
  meta: string;
  /** The entry's line of business tags (JSON): its subject (facts/resolve.ts `subjectOfEntry`). */
  tags: string;
}

const subjectOfRow = (r: Row) => subjectOfEntry(JSON.parse(r.tags || "[]") as string[]);

/** Each fact from `facts` as one subject reads it, read once per company. */
function perCompany(db: Db, facts: FactCandidate[]): (r: Row) => FactCandidate[] {
  const read = new Map<FactCompany | null, FactCandidate[]>();
  return (r) => {
    const subject = subjectOfRow(r);
    if (!read.has(subject.company)) read.set(subject.company, forSubject(db, facts, subject));
    return read.get(subject.company)!;
  };
}


function answerRows(db: Db, ids?: string[]): Row[] {
  if (ids && ids.length === 0) return [];
  const where = ids ? `AND content_item_id IN (${ids.map(() => "?").join(", ")})` : "";
  return rawClient(db)
    .prepare(
      `SELECT content_item_id AS id, coalesce(content_text_or_reference, '') AS body, content_hash AS hash, coalesce(metadata, '{}') AS meta, coalesce(line_of_business_tags, '[]') AS tags FROM content_items
       WHERE content_type IN (${ANSWER_TYPES.map(() => "?").join(", ")}) AND trust_status NOT IN (${RETIRED_TRUST.map(() => "?").join(", ")}) ${where}`,
    )
    .all(...ANSWER_TYPES, ...RETIRED_TRUST, ...(ids ?? [])) as Row[];
}

interface StoredCheck extends StoredLinks {
  at?: string;
  unregistered?: number;
  rules?: number;
}

/** An answer's links as the rules give them now (`answerLinks`), from its row as stored. */
const linksFor = (r: Row, cert: CertificationRead): FactLink[] => answerLinks(r.body, (JSON.parse(r.meta) as { facts_check?: StoredCheck }).facts_check, cert);

/** Each answer's certification read, by its own subject (D-547, D-602). */
function readsOf(db: Db, registry: readonly FactRow[]): (r: Row) => CertificationRead {
  const of = certificationReads(db, registry);
  return (r) => of(subjectOfRow(r));
}

/** TSI's certification read: which facts are certifications, and whether the old list is still what the check reads. */
const tsiRead = (db: Db, registry: readonly FactRow[]) => certificationRead(registry, readCertificationRows(db));

/**
 * D-553. The answers that name the standard of any of the certification facts `ids`, linked or not:
 * a change to a standard can link a mention no link names yet, such as a TSI Canada answer's first
 * SOC 2 position. Undefined when none of `ids` is a standard's fact.
 */
function namingStandards(db: Db, ids: ReadonlySet<string>): RegExp | undefined {
  const mentions = [...new Set(readCertificationRows(db).filter((c) => ids.has(c.fact_id)).flatMap((c) => standardByKey(c.standard)?.mention ?? []))];
  return mentions.length ? mentionOf(mentions, "i") : undefined;
}

const sameLinks = (a: FactLink[], b: FactLink[]) => {
  const key = (l: FactLink) => `${l.fact_id}\u0000${l.mention}\u0000${l.verdict}`;
  const bs = new Set(b.map(key));
  return a.length === b.length && a.every((l) => bs.has(key(l)));
};

/**
 * Model-free, about a regex pass over the answers: brings their links up to their current text,
 * every answer's, or only `ids`'. Answers the facts check never read link only their certification
 * claims until it does. Says which answers it changed. A retired answer keeps the links it had:
 * the counts leave it out, and a restore reads it again.
 */
function bringLinksUpToDate(db: Db, ids?: readonly string[]): LinksRefresh {
  const client = rawClient(db);
  const certOf = readsOf(db, db.select().from(facts_registry).all());
  const rows = answerRows(db, ids ? [...ids] : undefined);
  const existing = new Map<string, Array<FactLink & { content_hash: string }>>();
  const where = ids ? `WHERE content_item_id IN (${rows.map(() => "?").join(", ")})` : "";
  if (!ids || rows.length) {
    for (const l of client.prepare(`SELECT content_item_id AS id, fact_id, mention, claim_text, verdict, content_hash FROM fact_links ${where}`).all(...(ids ? rows.map((r) => r.id) : [])) as Array<FactLink & { id: string; content_hash: string }>) {
      (existing.get(l.id) ?? existing.set(l.id, []).get(l.id)!).push(l);
    }
  }
  const changed: string[] = [];
  const older_text: string[] = [];
  for (const r of rows) {
    const had = existing.get(r.id) ?? [];
    const links = linksFor(r, certOf(r));
    const sameText = had.every((l) => l.content_hash === r.hash);
    if (sameText && sameLinks(had, links)) continue;
    writeLinks(db, r.id, r.hash, links);
    changed.push(r.id);
    if (!sameText) older_text.push(r.id);
  }
  return { changed, older_text };
}

export interface LinksRefresh {
  /** The answers whose links changed. */
  changed: string[];
  /**
   * Of those, the answers whose links were made for older text: a save that changed the words skipped
   * its refresh. An answer that had no links cannot show this, so during the one quiet check under new
   * rules a skipped refresh on such an answer goes unreported; the next check reports it.
   */
  older_text: string[];
}

/**
 * The version of the rules that decide an answer's links: fact-link-rules.ts, the certification
 * check and the standards it reads. The "link rules" test in fact-links-writes.test.ts records a
 * fingerprint of that code for this version, so a PR that changes it fails until it raises this.
 * The first backstop check after the deploy then brings every answer's links up to the new rules
 * without reading that as a missed write. The same idea as FACTS_CHECK_RULES for stored facts reads.
 * 3 (D-596): "aligned" beside a standard TSI does not hold links green.
 * 4: the rules in their own file, tied to their code; D-622's plain mention of a law (#1304) counted.
 */
export const LINK_RULES = 4;
const LINK_RULES_KEY = "fact_links_rules";

/** The link rules the backstop last checked under; undefined before the first check. */
function storedLinkRules(db: Db): unknown {
  return db.select().from(settings).where(eq(settings.key, LINK_RULES_KEY)).get()?.value;
}

/** Every answer's links, up to its current text. The sweep and `checkFactLinks` call it. */
export function refreshFactLinks(db: Db): LinksRefresh {
  return bringLinksUpToDate(db);
}

/**
 * The backstop, at start-up and every fifteen minutes. Every write keeps its answer's links up to
 * date, so this should find nothing. When it does, a write missed its refresh: it brings those
 * links up to date and records a failure that names the entries, so the write gets fixed.
 * The first check under new link rules (`LINK_RULES`) changes links because of the rules, not a
 * write: it logs those and stores the rules, and fails only on links made for older text.
 */
export function checkFactLinks(db: Db): LinksRefresh {
  const was = storedLinkRules(db);
  const r = refreshFactLinks(db);
  const newRules = was !== LINK_RULES;
  if (newRules) {
    putSetting(db, LINK_RULES_KEY, LINK_RULES, new Date().toISOString());
    log.info("fact_links", "links brought up to the current link rules", { answers: r.changed.length, from: was ?? null, to: LINK_RULES });
  }
  const missed = newRules ? r.older_text : r.changed;
  const problem = missed.length ? new Error(factLinksFinding(db, missed)) : null;
  if (problem) log.error("fact_links", "a write left fact links out of date", { content_item_ids: missed });
  if (problem) backgroundRunFailed(db, "fact_links", problem);
  else backgroundRunWorked(db, "fact_links");
  return r;
}

/** "Signet brought the fact links for 2 answers up to date. A save did not do it. Answers: “A”, “B”." */
export function factLinksFinding(db: Db, ids: readonly string[]): string {
  const shown = ids.slice(0, 5);
  const titles = rawClient(db)
    .prepare(`SELECT title FROM content_items WHERE content_item_id IN (${shown.map(() => "?").join(", ")}) ORDER BY title`)
    .all(...shown) as Array<{ title: string }>;
  const more = ids.length - shown.length;
  const names = `${titles.map((t) => `“${t.title.trim()}”`).join(", ")}${more ? `, and ${more} more` : ""}`;
  return `Signet brought the fact links for ${ids.length} ${ids.length === 1 ? "answer" : "answers"} up to date. A save did not do it. ${ids.length === 1 ? "Answer" : "Answers"}: ${names}.`;
}

/**
 * D-553. A certification fact just added, or put back: the answers that mention its standard are read
 * again at once, model-free, each against its own company's set (D-602). Their stored certification
 * flags (an amber "not on the list" until now) and their links are replaced, so Facts counts them and
 * the Library filter sees the change.
 */
export function rereadStandard(db: Db, mention: string): { answers: number } {
  const re = mentionOf([mention], "i");
  const certOf = readsOf(db, db.select().from(facts_registry).all());
  const client = rawClient(db);
  const update = client.prepare(`UPDATE content_items SET metadata = ? WHERE content_item_id = ?`);
  let answers = 0;
  for (const r of answerRows(db).filter((a) => re.test(a.body))) {
    const read = certOf(r);
    const meta = JSON.parse(r.meta) as Record<string, unknown> & { facts_check?: StoredCheck };
    const stored = meta.facts_check?.text_hash === textHashOf(r.body) ? meta.facts_check : undefined;
    const fresh = certificationCheck(r.body, read.set);
    if (stored) update.run(JSON.stringify({ ...meta, facts_check: { ...stored, flags: keptFlags([...(stored.flags ?? []).filter((f) => f.kind !== "d3_certification"), ...fresh]) } }), r.id);
    writeLinks(db, r.id, r.hash, linksFor(r, read));
    answers++;
  }
  return { answers };
}

/**
 * The links of the answers a write just changed, read again in the same transaction. Every write
 * to `content_items` that changes an answer's words, type, trust or facts read calls it, inside a
 * transaction as `refreshAnswerLinks(txDb(tx), ids)`, so the Facts registry counts are right the
 * moment the write commits and roll back with it.
 */
export function refreshAnswerLinks(db: Db, ids: readonly string[]): LinksRefresh {
  return ids.length ? bringLinksUpToDate(db, ids) : { changed: [], older_text: [] };
}

export interface FactLinkCount {
  answers: number;
  /** Of those, answers with a statement of it the registry disagrees with, or a certification claim that may not be made. */
  disagree: number;
}

/** An entry's line tags as stored; tags that do not read as a list count as none, so one bad row never fails a page. */
const tagsOf = (tags: string | null): string[] => {
  try {
    const v: unknown = JSON.parse(tags || "[]");
    return Array.isArray(v) ? v.filter((t): t is string => typeof t === "string") : [];
  } catch {
    return [];
  }
};

/** D-602: the certification set an entry reads: its company's own (TSI Canada), else TSI's. */
export const setOfEntry = (tags: string | null): Entity => {
  const { company } = subjectOfEntry(tagsOf(tags));
  return keepsOwnCertifications(company) ? company : "TSI";
};

/**
 * Per fact id, the answers in use that state it, on their current text. A superseded row's links count toward the row that replaced it.
 * D-602: with `set`, only the answers that read that certification set, so each set's row counts its own answers.
 */
export function factLinkCounts(db: Db, set?: Entity): Map<string, FactLinkCount> {
  const effective = new Map<string, string>();
  for (const c of factsFor(db, REGISTRY_SUBJECT)) {
    effective.set(c.fact.fact_id, c.fact.fact_id);
    if (c.superseded) effective.set(c.superseded.fact_id, c.fact.fact_id);
  }
  const links = rawClient(db)
    .prepare(
      `SELECT l.fact_id, l.content_item_id AS id, max(l.verdict IN ('red', 'blocked')) AS bad, c.line_of_business_tags AS tags FROM fact_links l
       JOIN content_items c ON c.content_item_id = l.content_item_id AND c.content_hash = l.content_hash
       WHERE c.trust_status NOT IN (${RETIRED_TRUST.map(() => "?").join(", ")})
       GROUP BY l.fact_id, l.content_item_id`,
    )
    .all(...RETIRED_TRUST) as Array<{ fact_id: string; id: string; bad: number; tags: string | null }>;
  const per = new Map<string, Map<string, boolean>>();
  for (const l of links) {
    if (set && setOfEntry(l.tags) !== set) continue;
    const id = effective.get(l.fact_id) ?? l.fact_id;
    const m = per.get(id) ?? per.set(id, new Map()).get(id)!;
    m.set(l.id, (m.get(l.id) ?? false) || l.bad === 1);
  }
  return new Map([...per].map(([id, m]) => [id, { answers: m.size, disagree: [...m.values()].filter(Boolean).length }]));
}

/**
 * Per fact id, the answers counted as disagreeing in `factLinkCounts`, by id and title, so "2 disagree"
 * opens those two entries rather than a filter that may hold none of them.
 */
export function disagreeingAnswers(db: Db, set?: Entity): Map<string, Array<{ id: string; title: string }>> {
  return answersPerFact(db, true, set);
}

/** Per fact id, every answer counted in `factLinkCounts`, by id and title: what a fact that cannot be deleted lists (D-539). */
export function statingAnswers(db: Db): Map<string, Array<{ id: string; title: string }>> {
  return answersPerFact(db, false);
}

function answersPerFact(db: Db, onlyDisagreeing: boolean, set?: Entity): Map<string, Array<{ id: string; title: string }>> {
  const effective = new Map<string, string>();
  for (const c of factsFor(db, REGISTRY_SUBJECT)) {
    effective.set(c.fact.fact_id, c.fact.fact_id);
    if (c.superseded) effective.set(c.superseded.fact_id, c.fact.fact_id);
  }
  const rows = rawClient(db)
    .prepare(
      `SELECT DISTINCT l.fact_id, c.content_item_id AS id, c.title, c.line_of_business_tags AS tags FROM fact_links l
       JOIN content_items c ON c.content_item_id = l.content_item_id AND c.content_hash = l.content_hash
       WHERE ${onlyDisagreeing ? "l.verdict IN ('red', 'blocked') AND " : ""}c.trust_status NOT IN (${RETIRED_TRUST.map(() => "?").join(", ")})
       ORDER BY c.title`,
    )
    .all(...RETIRED_TRUST) as Array<{ fact_id: string; id: string; title: string; tags: string | null }>;
  const out = new Map<string, Array<{ id: string; title: string }>>();
  for (const r of rows) {
    if (set && setOfEntry(r.tags) !== set) continue;
    const key = effective.get(r.fact_id) ?? r.fact_id;
    const list = out.get(key) ?? out.set(key, []).get(key)!;
    if (!list.some((e) => e.id === r.id)) list.push({ id: r.id, title: r.title });
  }
  return out;
}

export interface FanOutReport {
  label: string;
  from: string;
  /** Null when no fact of the name is left (D-574): its figures read as not in the registry. */
  to: string | null;
  answers: number;
  now_disagree: number;
  now_agree: number;
}

/**
 * Compares the registry before and after a write (an import) and, for every fact whose value
 * changed, reads its linked answers again against the new value. One report per changed fact.
 */
/** `undoes`: the turn or run an Undo takes back, when the reading is part of one (D-536), so the record of it says so. */
export function fanOutFactChanges(db: Db, before: FactRow[], opts: FanOutOpts): FanOutReport[] {
  const after = db.select().from(facts_registry).all();
  const was = new Map(effectiveFacts(before).map((c) => [c.label, c.fact] as const));
  const changed = effectiveFacts(after).filter((c) => {
    const old = was.get(c.label);
    return old && old.value_text !== c.fact.value_text;
  });
  // D-574: a name no row holds any more, once its fact is deleted.
  const left = new Set(after.map((f) => f.label));
  const removed = [...was.entries()].filter(([label]) => !left.has(label));
  if (!changed.length && !removed.length) return [];
  // Links as they were read against the old values, before anything is reread.
  refreshFactLinksAgainst(db, before);
  return [...changed.map((c) => fanOutFact(db, after, c.label, was.get(c.label)!, opts)), ...removed.map(([label, old]) => unlinkFact(db, before, label, old, opts))];
}

/**
 * D-574. A fact deleted while Library answers state it: each figure linked to it reads as not in the
 * registry, as the check reads any figure no fact states (counted in `unregistered`), its flags for that
 * fact go, and so does its link. The answer records which fact went (`fact_change`, `to: null`).
 */
function unlinkFact(db: Db, before: FactRow[], label: string, old: FactRow, opts: { actor_id: string; correlation_id?: string; undoes?: Record<string, unknown> }): FanOutReport {
  const ids = new Set([...before.filter((r) => r.label === label).map((r) => r.fact_id), old.fact_id]);
  const client = rawClient(db);
  const linkedIds = (client.prepare(`SELECT DISTINCT content_item_id AS id FROM fact_links WHERE fact_id IN (${[...ids].map(() => "?").join(", ")})`).all(...ids) as Array<{ id: string }>).map((r) => r.id);
  const report: FanOutReport = { label, from: old.value_text, to: null, answers: 0, now_disagree: 0, now_agree: 0 };
  const at = new Date().toISOString();
  const update = client.prepare(`UPDATE content_items SET metadata = ? WHERE content_item_id = ?`);
  const certOf = readsOf(db, db.select().from(facts_registry).all());
  for (const r of answerRows(db, linkedIds)) {
    const all = linksOf(db, r.id).filter((l) => l.content_hash === r.hash);
    const mine = all.filter((l) => ids.has(l.fact_id));
    if (!mine.length) continue;
    const meta = JSON.parse(r.meta) as Record<string, unknown> & { facts_check?: StoredCheck };
    const hash = textHashOf(r.body);
    const stored = meta.facts_check?.text_hash === hash ? meta.facts_check : undefined;
    const fresh = mine.flatMap((l) => {
      const m = extractNumbers(l.mention)[0];
      return m ? [unregisteredFlag({ ...m, context: l.claim_text })] : [];
    });
    const facts_check: StoredCheck = {
      ...(stored ?? { text_hash: hash, unregistered: 0 }),
      flags: keptFlags([...(stored?.flags ?? []).filter((f) => !(f.kind === "number_check" && !!f.fact_id && ids.has(f.fact_id))), ...fresh]),
      links: (stored?.links ?? []).filter((l) => !ids.has(l.fact_id)),
      unregistered: (stored?.unregistered ?? 0) + fresh.length,
      at,
    };
    const after = { ...meta, facts_check, fact_change: { label, from: old.value_text, to: null, at } };
    update.run(JSON.stringify(after), r.id);
    writeLinks(db, r.id, r.hash, linksFor({ ...r, meta: JSON.stringify(after) }, certOf(r)));
    report.answers++;
  }
  recordEvent(db, {
    correlation_id: opts.correlation_id ?? randomUUID(),
    rfp_id: null,
    event_type: "library.facts_changed",
    actor_id: opts.actor_id,
    related_object_type: "fact",
    related_object_id: old.fact_id,
    metadata: { ...report, ...opts.undoes },
  });
  return report;
}

/** refreshFactLinks, with the certification read made against a given registry. */
function refreshFactLinksAgainst(db: Db, rows: FactRow[]): void {
  const certOf = readsOf(db, rows);
  for (const r of answerRows(db)) {
    const had = linksOf(db, r.id);
    if (had.length && had.every((l) => l.content_hash === r.hash)) continue;
    const links = linksFor(r, certOf(r));
    if (links.length || had.length) writeLinks(db, r.id, r.hash, links);
  }
}

type FanOutOpts = { actor_id: string; correlation_id?: string; undoes?: Record<string, unknown> };

function fanOutFact(db: Db, rows: FactRow[], label: string, old: FactRow, opts: FanOutOpts): FanOutReport {
  const candidate = effectiveFacts(rows).find((c) => c.label === label)!;
  const ids = new Set([...rows.filter((r) => r.label === label).map((r) => r.fact_id), old.fact_id]);
  // D-547: a company that keeps its own value for this fact is not reached by a change to TSI's.
  return reread(db, rows, candidate, ids, { from: old.value_text, to: candidate.fact.value_text, skip: isCompanyValue }, opts);
}

/**
 * D-547. A company's own value for a fact was set or taken back: that company's answers that state the
 * fact are read again against what they now read (the new value, or TSI's in its place). Model-free.
 */
export function fanOutCompanyValue(db: Db, input: { fact_id: string; company: FactCompany; from: string; actor_id: string; correlation_id?: string }): FanOutReport | null {
  const rows = db.select().from(facts_registry).all();
  const candidate = effectiveFacts(rows).find((c) => c.fact.fact_id === input.fact_id || c.superseded?.fact_id === input.fact_id);
  if (!candidate) return null;
  const ids = new Set([candidate.fact.fact_id, ...(candidate.superseded ? [candidate.superseded.fact_id] : [])]);
  // D-602: a certification the company's own set no longer has is no fact for it at all.
  const now = forSubject(db, [candidate], { rfp_id: null, company: input.company, line: null })[0];
  return reread(db, rows, candidate, ids, { from: input.from, to: now?.fact.value_text ?? "", only: input.company }, input);
}

/**
 * Reads the answers that state a fact again, each against the fact's value for its own subject, and
 * records it. `only` keeps one company's answers; `skip` leaves out answers whose value did not change.
 */
function reread(
  db: Db,
  rows: FactRow[],
  candidate: FactCandidate,
  ids: Set<string>,
  how: { from: string; to: string; only?: FactCompany; skip?: (c: FactCandidate) => boolean },
  opts: FanOutOpts,
): FanOutReport {
  const { label, fact } = candidate;
  // Which facts are certifications is TSI's registry's; each answer reads them for its own company below.
  const read = tsiRead(db, rows);
  const cert = [...ids].some((id) => read.fact_ids.has(id));
  // The old list: a certification it no longer allows was a claim no link named, so every answer's claims are read again.
  const everyAnswer = cert && !!read.list_fact_id;
  // One fact per standard: the answers that name it, linked or not, since a change can link a mention no link names yet (D-553).
  const naming = cert && !everyAnswer ? namingStandards(db, ids) : undefined;
  const client = rawClient(db);
  const linkedIds = (client.prepare(`SELECT DISTINCT content_item_id AS id FROM fact_links WHERE fact_id IN (${[...ids].map(() => "?").join(", ")})`).all(...ids) as Array<{ id: string }>).map((r) => r.id);
  const linked = new Set(linkedIds);
  const answers = everyAnswer || naming ? answerRows(db).filter((r) => everyAnswer || linked.has(r.id) || naming!.test(r.body)) : answerRows(db, linkedIds);
  const report: FanOutReport = { label, from: how.from, to: how.to, answers: 0, now_disagree: 0, now_agree: 0 };
  const at = new Date().toISOString();
  const update = client.prepare(`UPDATE content_items SET metadata = ? WHERE content_item_id = ?`);
  const readFor = perCompany(db, [candidate]);
  const certOf = readsOf(db, rows);

  for (const r of answers) {
    if (how.only && subjectOfRow(r).company !== how.only) continue;
    const mineFact = readFor(r)[0];
    // A certification is read from the set of the answer's own company, which a change to TSI's set does not reach (D-602).
    // A figure is read against the value its company reads, when it reads one.
    if (cert ? !!how.skip && keepsOwnCertifications(subjectOfRow(r).company) : !mineFact || how.skip?.(mineFact)) continue;
    const all = linksOf(db, r.id).filter((l) => l.content_hash === r.hash);
    const mine = all.filter((l) => ids.has(l.fact_id));
    const meta = JSON.parse(r.meta) as Record<string, unknown> & { facts_check?: StoredCheck };
    const hash = textHashOf(r.body);
    const stored = meta.facts_check?.text_hash === hash ? meta.facts_check : undefined;
    // This fact read again: the certification check, or each linked figure against the value it now reads.
    const fresh: GovernanceFlag[] = cert
      ? certificationCheck(r.body, certOf(r).set).filter((f) => everyAnswer || (!!f.fact_id && ids.has(f.fact_id)))
      : mine.flatMap((l) => {
          const m = extractNumbers(l.mention)[0];
          return m ? [flagFor({ ...m, context: l.claim_text }, mineFact)] : [];
        });
    const isThisFact = (f: GovernanceFlag) =>
      cert ? f.kind === "d3_certification" && (everyAnswer || (!!f.fact_id && ids.has(f.fact_id))) : f.kind === "number_check" && !!f.fact_id && ids.has(f.fact_id);
    const newLinks = cert ? certificationLinks(r.body, certOf(r)).filter((l) => ids.has(l.fact_id)) : linksFromFlags(fresh, undefined);
    if (!mine.length && !fresh.length && !newLinks.length) continue;
    const facts_check: StoredCheck = {
      ...(stored ?? { text_hash: hash, unregistered: 0 }),
      flags: keptFlags([...(stored?.flags ?? []).filter((f) => !isThisFact(f)), ...fresh]),
      // Certification links are read fresh each time, so only figures are kept with the read.
      links: [...(stored?.links ?? []).filter((l) => !ids.has(l.fact_id)), ...(cert ? [] : newLinks)],
      at,
    };
    const after = { ...meta, facts_check, fact_change: { label, from: how.from, to: how.to, at } };
    update.run(JSON.stringify(after), r.id);
    // The links as the rules give them for the read just stored, the same the backstop derives.
    writeLinks(db, r.id, r.hash, linksFor({ ...r, meta: JSON.stringify(after) }, certOf(r)));
    report.answers++;
    if (fresh.some((f) => f.verdict === "red" || f.verdict === "blocked")) report.now_disagree++;
    else report.now_agree++;
  }

  recordEvent(db, {
    correlation_id: opts.correlation_id ?? randomUUID(),
    rfp_id: null,
    event_type: "library.facts_changed",
    actor_id: opts.actor_id,
    related_object_type: "fact",
    related_object_id: fact.fact_id,
    metadata: { ...report, ...(how.only ? { company: how.only } : {}), ...opts.undoes },
  });
  return report;
}

/**
 * D-101. A fact just added from figures the library states (facts/proposals.ts): each answer found
 * stating it is read against it at once, with no model call, where the facts check has read the
 * answer's current text. Its amber "not in the registry" flag for those words becomes green or
 * red, and a link. An answer the check never read links when it is.
 */
export function linkNewFact(db: Db, fact: FactRow, mentions: Array<{ content_item_id: string; mention: NumberMention }>): { answers: number; disagree: number; changed: number } {
  const byItem = new Map<string, NumberMention[]>();
  for (const m of mentions) (byItem.get(m.content_item_id) ?? byItem.set(m.content_item_id, []).get(m.content_item_id)!).push(m.mention);
  const candidate = { label: fact.label, fact, superseded: null };
  const update = rawClient(db).prepare(`UPDATE content_items SET metadata = ? WHERE content_item_id = ?`);
  const at = new Date().toISOString();
  // `changed`: answers still in use whose words changed since the check read them (D-574's Undo says so).
  const report = { answers: 0, disagree: 0, changed: 0 };
  const certOf = readsOf(db, db.select().from(facts_registry).all());
  for (const r of answerRows(db, [...byItem.keys()])) {
    const meta = JSON.parse(r.meta) as Record<string, unknown> & { facts_check?: StoredCheck };
    const stored = meta.facts_check;
    if (!stored || stored.text_hash !== textHashOf(r.body)) {
      report.changed++;
      continue;
    }
    const said = byItem.get(r.id)!;
    // The figure's digits: the check may have read it with marks around it ("**10,000**").
    const digits = (t: string) => t.replace(/[^\d.]/g, "");
    const words = new Set(said.map((m) => digits(m.text)));
    const fresh = said.map((m) => flagFor(m, candidate));
    const newLinks = linksFromFlags(fresh, undefined);
    const facts_check: StoredCheck = {
      ...stored,
      flags: keptFlags([...(stored.flags ?? []).filter((f) => !(f.kind === "number_check" && f.verdict === "amber" && words.has(digits(quoted(f))))), ...fresh]),
      links: [...(stored.links ?? []), ...newLinks],
      unregistered: Math.max(0, (stored.unregistered ?? 0) - said.length),
      at,
    };
    const after = JSON.stringify({ ...meta, facts_check });
    update.run(after, r.id);
    writeLinks(db, r.id, r.hash, linksFor({ ...r, meta: after }, certOf(r)));
    report.answers++;
    if (fresh.some((f) => f.verdict === "red")) report.disagree++;
  }
  return report;
}
