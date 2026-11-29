import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { content_items, facts_registry, rfp_opportunities, shipped_answers } from "@/lib/domain/schema";
import { countGrouped } from "@/lib/format/count";
import { extractNumbers, normalizeUnit } from "@/lib/governance/numbers";
import { COMPANY_VALUE, companyName, effectiveFacts, forSubject, isCompanyValue, isFactCompany, subjectOfEntry, type FactCandidate, type FactRow } from "@/lib/facts/resolve";
import { editContentItem } from "@/lib/library/edit";
import { decidedIds } from "@/lib/library/inbox";
import { rawClient } from "@/lib/retrieve/fts";
import { UNUSABLE_TRUST } from "@/lib/retrieve/search";
import type { DiffPart } from "@/lib/export/changes-view";
import { recordEvent } from "@/lib/domain/events";

/**
 * D-123 (review item 13). A registry fact that a library answer states differently
 * comes with the edit, not only the red flag: "Company headcount: 12 answers say 4,900. The
 * registry says 10,000+." Each answer's words are shown with the figure changed, and a person
 * updates them one at a time or all at once. Model-free: the facts check already linked the
 * figure to the fact (fact_links), so the edit is the figure swapped for the registry's value,
 * keeping the answer's own unit word and hedge.
 *
 * Proposals only. Accepting writes the entry's next version through `editContentItem`, so an
 * approved entry goes back to review and nothing raises trust (rule 12). Dismissing writes
 * `content.candidate_dismissed`. A proposal stands while the link does: a new registry value
 * or new words make a new one. No table: the proposals are read from the links each time.
 */

const CANDIDATE_PREFIX = "fact_edit:";

export interface FactEdit {
  /** Candidate id, shared with the Inbox's decided set. */
  id: string;
  content_item_id: string;
  title: string;
  version: number;
  trust_status: string;
  /** The words the answer states, and what they become. */
  from: string;
  to: string;
  parts: DiffPart[];
}

export interface FactEditGroup {
  fact_id: string;
  /** The fact's label; "Number of sites (TSI Canada)" for a company's own value (D-547). */
  label: string;
  value_text: string;
  /** The company whose own value the edits bring answers in line with; null for the registry's (TSI's). */
  company: string | null;
  /** The figures the answers state instead, most common first. */
  stated: string[];
  edits: FactEdit[];
}

/** Hedges written before a figure ("about 4,900"). Kept when the registry's value has none of its own. */
const HEDGE = /^(over|more than|at least|under|less than|fewer than|up to|about|approximately|nearly|roughly)\s+/i;

/**
 * The words that replace a stated figure: the registry's value, with the answer's own unit word
 * ("employees") and hedge ("about") kept where the value has none. Null when the value isn't a
 * single figure ("$25.7B primary / $19.7B lower bound"), or states a different unit.
 */
export function replacementFor(mention: string, value_text: string): string | null {
  const said = extractNumbers(mention)[0];
  const vals = extractNumbers(value_text);
  const val = vals[0];
  if (!said || !val || vals.length !== 1) return null;
  // The value is the figure and nothing else ("10,000+", "~$454M", "99.9%").
  if (value_text.replace(val.text, "").replace(/[\s.,;:()]/g, "") !== "") return null;
  const saidUnit = normalizeUnit(said.unit);
  const valUnit = normalizeUnit(val.unit);
  if (saidUnit && valUnit && saidUnit !== valUnit) return null;
  // D-389: a bare figure ("16") is not the registry's measure ("20+ sites"): it may count branches, years or anything.
  if (valUnit && !saidUnit) return null;

  let figure = val.text;
  // "4,900 employees" keeps "employees" when the registry writes "10,000+".
  const word = said.unit && said.unit !== "%" && said.unit !== "USD" ? /\s+([A-Za-z][A-Za-z-]+)$/.exec(said.text)?.[1] : undefined;
  if (word && !valUnit) figure = `${figure} ${word}`;
  const hedge = HEDGE.exec(said.text)?.[0];
  if (hedge && val.modifier === "exact") figure = `${hedge}${figure}`;
  return figure === said.text ? null : figure;
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** The stated words as a whole token: not inside a longer number or word. */
const tokenPattern = (words: string) => new RegExp(`(?<![\\w$~.,])${escape(words)}(?![\\w%+]|[.,]\\d)`, "g");

const CONTEXT_WORDS = 12;
const firstWords = (text: string, n: number) => text.match(new RegExp(`^\\s*(?:\\S+\\s+){0,${n - 1}}\\S+`))?.[0] ?? text;
const lastWords = (text: string, n: number) => text.match(new RegExp(`\\S+(?:\\s+\\S+){0,${n - 1}}\\s*$`))?.[0] ?? text;
const words = (text: string) => text.split(/\s+/).filter(Boolean).length;

/**
 * The answer's words around each change, the old figure struck and the new one added. Built
 * from the known swap, not a word diff, which would split "4,900" against "10,000+" by digit.
 */
export function factEditParts(body: string, from: string, to: string): DiffPart[] {
  const pieces = body.split(tokenPattern(from));
  const parts: DiffPart[] = [];
  pieces.forEach((text, i) => {
    const first = i === 0;
    const last = i === pieces.length - 1;
    let same = text;
    if (first && words(text) > CONTEXT_WORDS) same = `…${lastWords(text, CONTEXT_WORDS)}`;
    else if (last && words(text) > CONTEXT_WORDS) same = `${firstWords(text, CONTEXT_WORDS)}…`;
    else if (!first && !last && words(text) > CONTEXT_WORDS * 2) same = `${firstWords(text, CONTEXT_WORDS)} … ${lastWords(text, CONTEXT_WORDS)}`;
    if (same) parts.push({ kind: "same", text: same });
    // Struck words would run straight into the new ones ("4,90010,000+").
    if (!last) parts.push({ kind: "del", text: `${from} ` }, { kind: "add", text: to });
  });
  return parts;
}

/** The answer's words with every place it states `from` changed to `to`. The same words when it doesn't. */
export function applyFactEdit(body: string, from: string, to: string): string {
  return body.replace(tokenPattern(from), () => to);
}

const editId = (content_item_id: string, fact_id: string, from: string, to: string) =>
  `${CANDIDATE_PREFIX}${createHash("sha1").update(`${content_item_id}\u0000${fact_id}\u0000${from}\u0000${to}`).digest("hex").slice(0, 20)}`;

/** Narrower parts of TSI. A figure said of one of them is not the company-wide registry figure. */
const PARTS: Array<{ name: string; pattern: RegExp }> = [
  { name: "TSI Canada", pattern: /\bTSI\s+Canada\b|\bCanad(?:a|ian)\b/i },
  { name: "TSI Healthcare", pattern: /\bTSI\s+Healthcare\b/i },
];

/** Whether some words name a client. */
export type ClientMatch = (text: string) => boolean;

/**
 * D-396. The buyers and clients Signet knows (each RFP's issuer and short name, each shipped bid's
 * buyer): a figure in a sentence that names one is that client's, not all of TSI's.
 * A short name ("FAU") matches in its own case; a longer one in any case. Null when there are none.
 */
export function knownClients(db: Db): ClientMatch | null {
  const names = new Set<string>();
  for (const r of db.select({ a: rfp_opportunities.issuer_name, b: rfp_opportunities.client_short_name }).from(rfp_opportunities).all()) for (const n of [r.a, r.b]) if (n) names.add(n.trim());
  for (const r of db.selectDistinct({ a: shipped_answers.buyer }).from(shipped_answers).all()) if (r.a) names.add(r.a.trim());
  const usable = [...names].filter((n) => n.length >= 3 && !/^(?:TSI|Transworld)\b/i.test(n)).sort((a, b) => b.length - a.length);
  if (!usable.length) return null;
  const pattern = (list: string[], flags: string) => (list.length ? new RegExp(`(?<!\\w)(?:${list.map(escape).join("|")})(?!\\w)`, flags) : null);
  const long = pattern(usable.filter((n) => n.length >= 6), "i");
  const short = pattern(usable.filter((n) => n.length < 6), "");
  return (text) => !!long?.test(text) || !!short?.test(text);
}

/** Every sentence or line of `body` that states `mention` as a whole figure: the edit changes them all. */
function sentencesOf(body: string, mention: string): string[] {
  return body.split(/\n+|(?<=[.!?])\s+/).filter((line) => tokenPattern(mention).test(line));
}

/**
 * D-389. Whether the answer states the figure of the same thing the registry does. Not when the
 * sentence (or the answer's title) is about a narrower part of TSI the fact does not name ("TSI
 * Canada has two (16) branch locations" against all of TSI's sites), or when the figure is a
 * figure is in brackets with a spelled-out number ("two (16)", "16 (sixteen)"), which needs a person, not
 * the registry's value. Every sentence that states the figure must pass, because the edit changes them all.
 */
export function statesSameThing(body: string, title: string, mention: string, fact: Pick<FactRow, "label" | "value_text">, clients: ClientMatch | null = null): boolean {
  const sentences = sentencesOf(body, mention);
  if (!sentences.length) return false;
  const factWords = `${fact.label} ${fact.value_text}`;
  for (const part of PARTS) if (part.pattern.test(title) && !part.pattern.test(factWords)) return false;
  // D-396: a sentence about a named client states that client's figure ("For Denver Health we staff 3 sites").
  const forClient = (text: string) => !!clients && clients(text) && !clients(factWords);
  if (forClient(title)) return false;
  const spelled = "(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty)";
  const figure = escape(mention);
  // "two (16)" and "16 (sixteen)": the words disagree with themselves or restate the figure, so a person reads it.
  const bracketed = new RegExp(`\\b${spelled}\\s*\\(\\s*${figure}\\s*\\)|(?<![\\w.,])${figure}\\s*\\(\\s*${spelled}\\b[^)]*\\)`, "i");
  // The edit replaces every place the answer states the figure, so every one of them must be about the same thing.
  return sentences.every((sentence) => !bracketed.test(sentence) && !forClient(sentence) && PARTS.every((part) => !part.pattern.test(sentence) || part.pattern.test(factWords)));
}

interface LinkRow {
  content_item_id: string;
  fact_id: string;
  mention: string;
  title: string;
  version: number;
  trust_status: string;
  body: string;
  tags: string;
}

/** "TSI Canada", from a company value's source. */
function companyNameOf(source: string): string {
  const id = source.slice(COMPANY_VALUE.length);
  return isFactCompany(id) ? companyName(id) : id;
}

/** Every registry fact a usable library answer states differently, with the edit that brings it in line. */
export function factEdits(db: Db): FactEditGroup[] {
  const rows = db.select().from(facts_registry).all();
  // A superseded row's links point at the value that won (D1: 4,900 read against 10,000+).
  const registry = effectiveFacts(rows);
  const labelOf = new Map<string, string>();
  for (const c of registry) for (const r of rows.filter((x) => x.label === c.label)) labelOf.set(r.fact_id, c.label);
  // D-547: each answer's figure is brought in line with the value its subject reads: TSI's, or its company's own.
  // TSI's value read for a company with none of its own is never proposed (that read is amber, so it has no red link).
  const read = new Map<string | null, Map<string, FactCandidate>>();
  const currentFor = (tags: string, fact_id: string): FactCandidate | undefined => {
    const subject = subjectOfEntry(JSON.parse(tags || "[]") as string[]);
    if (!read.has(subject.company)) read.set(subject.company, new Map(forSubject(db, registry, subject).map((c) => [c.label, c] as const)));
    const label = labelOf.get(fact_id);
    return label === undefined ? undefined : read.get(subject.company)!.get(label);
  };

  const links = rawClient(db)
    .prepare(
      `SELECT l.content_item_id, l.fact_id, l.mention, c.title, c.version, c.trust_status, coalesce(c.content_text_or_reference, '') AS body, coalesce(c.line_of_business_tags, '[]') AS tags
         FROM fact_links l JOIN content_items c ON c.content_item_id = l.content_item_id AND c.content_hash = l.content_hash
        WHERE l.verdict = 'red' AND c.trust_status NOT IN (${UNUSABLE_TRUST.map(() => "?").join(", ")})
        ORDER BY c.title`,
    )
    .all(...UNUSABLE_TRUST) as LinkRow[];

  const decided = decidedIds(db);
  const clients = knownClients(db);
  const groups = new Map<string, FactEditGroup & { counts: Map<string, number> }>();
  const seen = new Set<string>();
  for (const l of links) {
    const candidate = currentFor(l.tags, l.fact_id);
    if (!candidate || candidate.borrowed_for) continue;
    const { fact } = candidate;
    const company = isCompanyValue(candidate) ? companyNameOf(fact.source) : null;
    const to = replacementFor(l.mention, fact.value_text);
    if (!to || !statesSameThing(l.body, l.title, l.mention, fact, clients)) continue;
    const id = editId(l.content_item_id, fact.fact_id, l.mention, to);
    if (decided.has(id) || seen.has(id)) continue;
    const after = applyFactEdit(l.body, l.mention, to);
    if (after === l.body) continue;
    seen.add(id);
    const key = `${fact.fact_id}\u0000${company ?? ""}`;
    const g = groups.get(key) ?? { fact_id: fact.fact_id, label: company ? `${fact.label} (${company})` : fact.label, value_text: fact.value_text, company, stated: [], edits: [], counts: new Map<string, number>() };
    g.counts.set(l.mention, (g.counts.get(l.mention) ?? 0) + 1);
    g.edits.push({ id, content_item_id: l.content_item_id, title: l.title, version: l.version, trust_status: l.trust_status, from: l.mention, to, parts: factEditParts(l.body, l.mention, to) });
    groups.set(key, g);
  }
  return [...groups.values()]
    .map(({ counts, ...g }) => ({ ...g, stated: [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([m]) => m) }))
    .sort((a, b) => b.edits.length - a.edits.length || a.label.localeCompare(b.label));
}

export const factEditCount = (db: Db) => factEdits(db).reduce((n, g) => n + g.edits.length, 0);

/** "Company headcount: 12 answers say 4,900. The registry says 10,000+." */
export function factEditSummary(g: Pick<FactEditGroup, "label" | "value_text" | "stated" | "edits"> & { company?: string | null }): string {
  const said = g.stated.length === 1 ? g.stated[0] : `${g.stated.slice(0, -1).join(", ")} or ${g.stated.at(-1)}`;
  const source = g.company ? `The ${g.company} value is ${g.value_text}.` : `The registry says ${g.value_text}.`;
  return `${countGrouped(g.edits.length, "answer")} ${g.edits.length === 1 ? "says" : "say"} ${said}. ${source}`;
}

export type FactEditDecision = { as: "accept" } | { as: "dismiss"; note?: string };

export interface FactEditResult {
  ok: boolean;
  message: string;
  content_item_id?: string;
  /** Some approved answer went back to To review. */
  demoted?: boolean;
}

/** A person's decision on the edits in `ids`: each accepted edit writes its entry's next version. */
export function decideFactEdits(db: Db, input: { ids: string[]; decision: FactEditDecision; actor_id: string }): FactEditResult {
  if (!input.actor_id.trim()) return { ok: false, message: "A person has to decide these edits." };
  const byId = new Map(factEdits(db).flatMap((g) => g.edits.map((e) => [e.id, { e, g }] as const)));
  const picked = input.ids.map((id) => byId.get(id)).filter((x): x is NonNullable<typeof x> => !!x);
  if (!picked.length) return { ok: false, message: "Those edits were already decided, or the answers no longer say that." };

  if (input.decision.as === "dismiss") {
    for (const { e, g } of picked) {
      recordEvent(db, {
        correlation_id: `library-fact-edit-${e.id.slice(CANDIDATE_PREFIX.length)}`,
        rfp_id: null,
        event_type: "content.candidate_dismissed",
        actor_type: "user",
        actor_id: input.actor_id,
        reason: input.decision.note?.trim() || null,
        related_object_type: "content_item",
        related_object_id: e.content_item_id,
        metadata: { candidate: e.id, kind: "fact_edit", fact_id: g.fact_id, from: e.from, to: e.to },
      });
    }
    return { ok: true, message: picked.length === 1 ? "Rejected. The answer is unchanged." : `Rejected ${picked.length}. The answers are unchanged.` };
  }

  let saved = 0;
  let demoted = 0;
  let last: string | undefined;
  const failed: string[] = [];
  for (const { e, g } of picked) {
    const item = db.select().from(content_items).where(eq(content_items.content_item_id, e.content_item_id)).get();
    if (!item) continue;
    const r = editContentItem(db, {
      content_item_id: e.content_item_id,
      body: applyFactEdit(item.content_text_or_reference ?? "", e.from, e.to),
      actor_id: input.actor_id,
      via: "app",
      base_version: e.version,
      note: `${g.company ? `The ${g.company} value is` : "The registry says"} ${g.value_text} for ${g.label}; the answer said ${e.from}.`,
      candidate: e.id,
    });
    if (!r.ok) {
      failed.push(e.title);
      continue;
    }
    saved++;
    if (r.demoted) demoted++;
    last = r.item.content_item_id;
  }
  if (!saved) return { ok: false, message: failed.length ? `Nothing saved. "${failed[0]}" changed since this was read; reload and try again.` : "Nothing saved." };
  const what = saved === 1 ? "Updated 1 answer" : `Updated ${saved} answers`;
  const back = !demoted ? "" : demoted === saved ? ` ${saved === 1 ? "It goes" : "They go"} back to To review.` : ` ${demoted} ${demoted === 1 ? "goes" : "go"} back to To review.`;
  const skipped = failed.length ? ` ${failed.length} changed since this was read and ${failed.length === 1 ? "was" : "were"} left alone.` : "";
  return { ok: true, message: `${what}.${back}${skipped}`, content_item_id: saved === 1 ? last : undefined, demoted: demoted > 0 };
}
