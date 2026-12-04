import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { textHash32 } from "@/lib/text/hash";
import type { Db } from "@/lib/domain/db";
import { facts_registry, settings, type GovernanceFlag } from "@/lib/domain/schema";
import { certificationCheck } from "@/lib/governance/certifications";
import { certificationSetOf, certificationsFact, readCertificationRows, type CertificationRow } from "@/lib/governance/certifications-fact";
import type { CertificationSet } from "@/lib/governance/certification-set";
import { STANDARDS } from "@/lib/governance/standards";
import { extractNumbers, flagFor, unregisteredFlag, type NumberMention } from "@/lib/governance/numbers";
import { effectiveFacts, factsFor, forSubject, isCompanyValue, keepsOwnCertifications, REGISTRY_SUBJECT, rowsFor, subjectOfEntry, type FactCandidate, type FactCompany, type FactRow } from "@/lib/facts/resolve";
import type { Entity } from "@/lib/domain/enums";
import { rawClient } from "@/lib/retrieve/fts";
import { keptFlags } from "./facts-flags";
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

export interface FactLink {
  fact_id: string;
  mention: string;
  claim_text: string;
  verdict: GovernanceFlag["verdict"];
}

const ANSWER_TYPES = ["atomic_answer", "past_response_example"];

const textHashOf = textHash32;

/** The words a number flag is about: its detail opens with them in quotes. */
const quoted = (f: GovernanceFlag) => /^"([^"]+)"/.exec(f.detail)?.[1]?.trim() ?? "";

/** Links from a facts read: figures matched to a fact (either way), and every certification claim. */
export function linksFromFlags(flags: GovernanceFlag[], certFactId: string | undefined): FactLink[] {
  const out = new Map<string, FactLink>();
  for (const f of flags) {
    // An amber links only when it is TSI's value read for a company that keeps none of its own (D-547): it is
    // about the fact, and it is never proposed as an edit. A pick the fact checker could not confirm does not link.
    if (f.kind === "number_check" && f.fact_id && (f.verdict === "green" || f.verdict === "red" || (f.verdict === "amber" && !!f.borrowed_for))) {
      const mention = quoted(f);
      if (mention) out.set(`${f.fact_id}\u0000${mention}`, { fact_id: f.fact_id, mention, claim_text: f.claim_text, verdict: f.verdict });
    } else if (f.kind === "d3_certification" && (f.fact_id ?? certFactId)) {
      // D-553: a claim links to its own standard's fact; a standard Facts says nothing about, to the old list while it is read.
      const fact_id = (f.fact_id ?? certFactId)!;
      out.set(`${fact_id}\u0000${f.claim_text}`, { fact_id, mention: f.claim_text, claim_text: f.claim_text, verdict: f.verdict });
    }
  }
  return [...out.values()];
}

/**
 * What the certification read of an answer links to, and every fact id that read can link to. With
 * one fact per standard, each mention links to its standard's fact, flagged or not, so changing one
 * standard reads again only the answers that name it (D-553).
 */
export interface CertificationRead {
  set: CertificationSet;
  /** The old list fact while it is what the check reads; claims about unlisted standards link to it. */
  list_fact_id: string | undefined;
  fact_ids: ReadonlySet<string>;
}

export function certificationRead(registry: readonly FactRow[], rows: readonly CertificationRow[], company: FactCompany | null = null): CertificationRead {
  const set = certificationSetOf(registry, rows, company);
  const ids = new Set(registry.map((r) => r.fact_id));
  const perStandard = rows.some((r) => ids.has(r.fact_id));
  const list_fact_id = perStandard ? undefined : certificationsFact(registry)?.fact_id;
  // Every certification fact, whichever company has a position on it (D-602), so a change to any of them reads its answers again.
  const fact_ids = new Set([...[...set.positions.values()].flatMap((p) => (p.fact_id ? [p.fact_id] : [])), ...rows.filter((r) => ids.has(r.fact_id)).map((r) => r.fact_id)]);
  if (list_fact_id) fact_ids.add(list_fact_id);
  return { set, list_fact_id, fact_ids };
}

const readCertifications = (db: Db, registry?: readonly FactRow[]) => certificationRead(registry ?? db.select().from(facts_registry).all(), readCertificationRows(db));

/** D-547: the certification read as each answer's company reads it (its own values in place of TSI's), read once per company. */
function certificationReads(db: Db, registry: readonly FactRow[]): (r: { tags: string }) => CertificationRead {
  const rows = readCertificationRows(db);
  const read = new Map<FactCompany | null, CertificationRead>();
  return (r) => {
    const subject = subjectOfEntry(JSON.parse(r.tags || "[]") as string[]);
    if (!read.has(subject.company)) read.set(subject.company, certificationRead(rowsFor(db, registry, subject), rows, subject.company));
    return read.get(subject.company)!;
  };
}

/** Pure: the links an answer's certification read gives: its flags, and each clean mention of a standard that has a fact. */
export function certificationLinks(body: string, read: CertificationRead, flags: GovernanceFlag[] = certificationCheck(body, read.set)): FactLink[] {
  const links = linksFromFlags(flags, read.list_fact_id);
  const flagged = flags.filter((f) => f.kind === "d3_certification").map((f) => f.claim_text.toLowerCase());
  const seen = new Set(links.map((l) => `${l.fact_id}\u0000${l.mention.toLowerCase()}`));
  for (const s of STANDARDS) {
    const fact_id = read.set.positions.get(s.key)?.fact_id;
    if (!fact_id) continue;
    for (const hit of body.matchAll(new RegExp(`\\b(?:${s.mention})\\b`, "gi"))) {
      const mention = hit[0];
      const key = `${fact_id}\u0000${mention.toLowerCase()}`;
      if (seen.has(key) || flagged.some((c) => c.includes(mention.toLowerCase()))) continue;
      seen.add(key);
      links.push({ fact_id, mention, claim_text: mention, verdict: "green" });
    }
  }
  return links;
}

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

interface StoredCheck {
  text_hash?: string;
  flags?: GovernanceFlag[];
  /** From D-085: every figure the read matched to a fact, agreeing ones too. */
  links?: FactLink[];
  at?: string;
  unregistered?: number;
  rules?: number;
}

/** An answer's links: its stored facts read (figures) when it was of this text, and a fresh certification read. */
function linksFor(r: Row, cert: CertificationRead): FactLink[] {
  const stored = (JSON.parse(r.meta) as { facts_check?: StoredCheck }).facts_check;
  const figures = stored && stored.text_hash === textHashOf(r.body) ? (stored.links ?? linksFromFlags(stored.flags ?? [], undefined)).filter((l) => !cert.fact_ids.has(l.fact_id)) : [];
  return [...figures, ...certificationLinks(r.body, cert)];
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
  const certOf = certificationReads(db, db.select().from(facts_registry).all());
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
 * The version of the rules that decide an answer's links: this file's link code, the certification
 * check and the standards it reads. Raise it in any PR that changes which links the same answers
 * and registry give; the "link rules" test in fact-links-writes.test.ts fails until you do. The
 * first backstop check after the deploy then brings every answer's links up to the new rules
 * without reading that as a missed write. The same idea as FACTS_CHECK_RULES for stored facts reads.
 */
/** 3 (D-596): "aligned" beside a standard TSI does not hold links green. */
export const LINK_RULES = 3;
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
 * The links of the answers a write just changed, read again in the same transaction. Every write
 * to `content_items` that changes an answer's words, type, trust or facts read calls it, inside a
 * transaction as `refreshAnswerLinks(txDb(tx), ids)`, so the Facts registry counts are right the
 * moment the write commits and roll back with it.
 */
/**
 * D-553. A certification fact just added: the answers that mention its standard are read again at
 * once, model-free. Their stored certification flags (an amber "not on the list" until now) and their
 * links are replaced, so Facts counts them and the Library filter sees the change.
 */
export function rereadStandard(db: Db, mention: string): { answers: number } {
  const re = new RegExp(`\\b(?:${mention})\\b`, "i");
  const read = readCertifications(db);
  const client = rawClient(db);
  const update = client.prepare(`UPDATE content_items SET metadata = ? WHERE content_item_id = ?`);
  let answers = 0;
  for (const r of answerRows(db).filter((a) => re.test(a.body))) {
    const meta = JSON.parse(r.meta) as Record<string, unknown> & { facts_check?: StoredCheck };
    const stored = meta.facts_check?.text_hash === textHashOf(r.body) ? meta.facts_check : undefined;
    const fresh = certificationCheck(r.body, read.set);
    if (stored) update.run(JSON.stringify({ ...meta, facts_check: { ...stored, flags: keptFlags([...(stored.flags ?? []).filter((f) => f.kind !== "d3_certification"), ...fresh]) } }), r.id);
    writeLinks(db, r.id, r.hash, linksFor(r, read));
    answers++;
  }
  return { answers };
}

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
    update.run(JSON.stringify({ ...meta, facts_check, fact_change: { label, from: old.value_text, to: null, at } }), r.id);
    writeLinks(db, r.id, r.hash, all.filter((l) => !ids.has(l.fact_id)).map(({ content_hash: _h, ...l }) => l));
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
  const certOf = certificationReads(db, rows);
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
  const read = readCertifications(db, rows);
  const cert = [...ids].some((id) => read.fact_ids.has(id));
  // The old list: a certification it no longer allows was a claim no link named, so every answer's claims are read again.
  // One fact per standard: every mention of it is linked, flagged or not, so only the answers that name it are (D-553).
  const everyAnswer = cert && !!read.list_fact_id;
  const client = rawClient(db);
  const linkedIds = everyAnswer ? undefined : (client.prepare(`SELECT DISTINCT content_item_id AS id FROM fact_links WHERE fact_id IN (${[...ids].map(() => "?").join(", ")})`).all(...ids) as Array<{ id: string }>).map((r) => r.id);
  const report: FanOutReport = { label, from: how.from, to: how.to, answers: 0, now_disagree: 0, now_agree: 0 };
  const at = new Date().toISOString();
  const update = client.prepare(`UPDATE content_items SET metadata = ? WHERE content_item_id = ?`);
  const readFor = perCompany(db, [candidate]);
  const certOf = certificationReads(db, rows);

  for (const r of answerRows(db, linkedIds)) {
    if (how.only && subjectOfRow(r).company !== how.only) continue;
    const mineFact = readFor(r)[0];
    if (how.skip?.(mineFact)) continue;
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
    if (!mine.length && !fresh.length) continue;
    const isThisFact = (f: GovernanceFlag) =>
      cert ? f.kind === "d3_certification" && (everyAnswer || (!!f.fact_id && ids.has(f.fact_id))) : f.kind === "number_check" && !!f.fact_id && ids.has(f.fact_id);
    const newLinks = cert ? certificationLinks(r.body, certOf(r)).filter((l) => ids.has(l.fact_id)) : linksFromFlags(fresh, undefined);
    const others = all.filter((l) => !ids.has(l.fact_id)).map(({ content_hash: _h, ...l }) => l);
    const facts_check: StoredCheck = {
      ...(stored ?? { text_hash: hash, unregistered: 0 }),
      flags: keptFlags([...(stored?.flags ?? []).filter((f) => !isThisFact(f)), ...fresh]),
      // Certification links are read fresh each time, so only figures are kept with the read.
      links: [...(stored?.links ?? []).filter((l) => !ids.has(l.fact_id)), ...(cert ? [] : newLinks)],
      at,
    };
    update.run(JSON.stringify({ ...meta, facts_check, fact_change: { label, from: how.from, to: how.to, at } }), r.id);
    writeLinks(db, r.id, r.hash, [...others, ...newLinks]);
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
    update.run(JSON.stringify({ ...meta, facts_check }), r.id);
    const kept = linksOf(db, r.id)
      .filter((l) => l.content_hash === r.hash)
      .map(({ content_hash: _h, ...l }) => l);
    writeLinks(db, r.id, r.hash, [...kept, ...newLinks]);
    report.answers++;
    if (fresh.some((f) => f.verdict === "red")) report.disagree++;
  }
  return report;
}
