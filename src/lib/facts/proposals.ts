import { randomUUID } from "node:crypto";
import type { Db } from "@/lib/domain/db";
import { facts_registry } from "@/lib/domain/schema";
import { eq } from "drizzle-orm";
import { candidatesFor, effectiveFacts, extractNumbers, normalizeUnit, type FactCandidate, type NumberMention } from "@/lib/governance/numbers";
import { linkNewFact } from "@/lib/library/fact-links";
import { rawClient } from "@/lib/retrieve/fts";
import { UNUSABLE_TRUST } from "@/lib/retrieve/search";
import { proseText } from "@/lib/text/rich";
import { addFact, type FactActResult } from "./stewardship";
import { recordEvent } from "@/lib/domain/events";

/**
 * D-101. The registry grows from what the library already says. Model-free: every figure an
 * answer in use states is read with the number check's own reader (governance/numbers.ts), and
 * figures no registry fact covers are grouped by what they count ("employees", "% uptime").
 * A group stated in several answers is a fact someone should own: the page proposes it, with the
 * values the answers give, and a person adds it (with the value they vouch for) or dismisses it.
 * Nothing here writes a fact.
 */

/** Answers that must state a figure before it is proposed. */
export const MIN_ANSWERS = 3;
export const MAX_PROPOSALS = 60;

/** Counted things that say nothing about TSI on their own. */
const NOISE = new Set(
  "page section question item step appendix attachment exhibit table figure line character word option tier level phase version point part row column am pm st nd rd th".split(" "),
);
/** Words that follow a number without naming what it counts ("800 now", "3 business days"). */
const NOT_COUNTED = new Set(
  "now also only then still just will can may not you your this these those there here when where who what new other such same different additional total business full key major primary calendar consecutive separate".split(" "),
);
/** Units too general to name a fact alone: the noun after them says what is counted ("% uptime", "years experience"). */
const GENERAL = new Set(["%", "usd", "year", "month", "week", "day", "hour", "minute", "second", "time", "percent"]);
/** "12 million calls": the scale belongs to the figure, and the noun after it is what is counted. */
const SCALE_WORD = new Set(["thousand", "million", "billion", "trillion"]);
/** Words skipped when looking for that noun. */
const FILLER = new Set(
  "in of and or the to with for a an at on by from that which per was were is are has have had we our they their it its as but than since across within into under over more less plus about all each every average annual annually approximately nearly roughly thousand million billion trillion".split(" "),
);

export interface ProposalMention {
  content_item_id: string;
  mention: NumberMention;
}

export interface FactProposal {
  /** What the figures count, e.g. "employees" or "% uptime". Stable, so a dismissal holds. */
  key: string;
  /** A name for the fact: "Employees", "Uptime (%)". */
  label: string;
  unit: string | null;
  /** Distinct answers that state a figure of this kind. */
  answers: number;
  /** The values stated, most-stated first, each with how many answers state it. */
  values: Array<{ text: string; value: number; answers: number }>;
  /** A few answers that state it, for the person deciding. */
  /** Each with its entry's trust, so a reader can tell an entry someone approved from an imported one. */
  examples: Array<{ content_item_id: string; title: string; context: string; trust_status: string }>;
}

/** The first real word after the figure and its unit: "$44B in receivables" -> "receivable", "30 years of experience" -> "experience". */
function nounAfter(text: string, from: number, unit: string): string | null {
  for (const w of text.slice(from, from + 60).toLowerCase().match(/[a-z][a-z-]+/g) ?? []) {
    if (FILLER.has(w) || normalizeUnit(w) === unit) continue;
    return w.length > 2 ? normalizeUnit(w) : null;
  }
  return null;
}

/** What a figure counts, or null when it is noise (a bare number, a page, a list step). */
export function mentionKey(text: string, m: NumberMention): string | null {
  const unit = normalizeUnit(m.unit);
  if (!unit || NOISE.has(unit) || NOT_COUNTED.has(unit)) return null;
  const u = unit === "usd" ? "$" : unit;
  if (SCALE_WORD.has(unit)) {
    const noun = nounAfter(text, m.index, unit);
    return noun && !NOISE.has(noun) && !NOT_COUNTED.has(noun) ? noun : null;
  }
  if (!GENERAL.has(unit)) return u;
  const noun = nounAfter(text, m.index, unit);
  return noun && !NOISE.has(noun) ? `${u} ${noun}` : null;
}

const cap = (s: string) => s[0].toUpperCase() + s.slice(1);
/** Nouns with no plural "s". */
const MASS = new Set(["people", "staff", "personnel", "data", "software", "equipment"]);

/** "employees" -> "Employees"; "% uptime" -> "Uptime (%)"; "$ receivable" -> "Receivable ($)"; "year experience" -> "Years experience". */
export function proposalLabel(key: string): string {
  const [head, ...rest] = key.split(" ");
  if (head === "%" || head === "$") return `${cap(rest.join(" "))} (${head})`;
  if (!rest.length) return cap(head.endsWith("s") || MASS.has(head) ? head : `${head}s`);
  return cap(`${head}s ${rest.join(" ")}`);
}

/**
 * The registry already holds a fact of this kind: one with the same unit near this value, or a
 * unitless one whose name says what the figure counts ("Operational scale — sites").
 */
function covered(key: string, m: NumberMention, facts: FactCandidate[]): boolean {
  const noun = key.split(" ").at(-1)!;
  return candidatesFor(m, facts).some((c) => !!normalizeUnit(c.fact.unit) || (c.label.toLowerCase().match(/[a-z]+/g) ?? []).some((w) => normalizeUnit(w) === noun));
}

/** The mention's context from a whole word: the reader cuts 40 characters either side, mid-word. */
const wholeWords = (m: NumberMention) => (m.index > 40 ? `…${m.context.replace(/^\S*\s+/, "")}` : m.context);

interface Scan {
  at: number;
  proposals: FactProposal[];
  mentions: Map<string, ProposalMention[]>;
}
const scans = new WeakMap<object, Scan>();
const SCAN_TTL_MS = 5 * 60_000;

/** Keys a person said are not facts. Read from the events, which keep who and when. */
function dismissedKeys(db: Db): Set<string> {
  const rows = rawClient(db).prepare(`SELECT metadata FROM workflow_events WHERE event_type = 'fact.proposal_dismissed'`).all() as Array<{ metadata: string }>;
  return new Set(rows.map((r) => (JSON.parse(r.metadata) as { key?: string }).key).filter((k): k is string => !!k));
}

function scan(db: Db): Scan {
  const key = rawClient(db);
  const cached = scans.get(key);
  if (cached && Date.now() - cached.at < SCAN_TTL_MS) return cached;

  const facts = effectiveFacts(db.select().from(facts_registry).all());
  const dismissed = dismissedKeys(db);
  const rows = rawClient(db)
    .prepare(
      `SELECT content_item_id AS id, title, trust_status, coalesce(content_text_or_reference, '') AS body FROM content_items
       WHERE trust_status NOT IN (${UNUSABLE_TRUST.map(() => "?").join(", ")}) AND length(trim(coalesce(content_text_or_reference, ''))) > 0`,
    )
    .all(...UNUSABLE_TRUST) as Array<{ id: string; title: string; trust_status: string; body: string }>;
  const trust = new Map(rows.map((r) => [r.id, r.trust_status]));

  const groups = new Map<string, { unit: string | null; mentions: ProposalMention[]; titles: Map<string, string> }>();
  for (const r of rows) {
    const text = proseText(r.body);
    for (const m of extractNumbers(text)) {
      const k = mentionKey(text, m);
      if (!k || dismissed.has(k)) continue;
      // A figure the registry already speaks to is the facts check's business, agreeing or not.
      if (covered(k, m, facts)) continue;
      const g = groups.get(k) ?? groups.set(k, { unit: m.unit, mentions: [], titles: new Map() }).get(k)!;
      g.mentions.push({ content_item_id: r.id, mention: m });
      g.titles.set(r.id, r.title);
    }
  }

  const mentions = new Map<string, ProposalMention[]>();
  const proposals: FactProposal[] = [];
  for (const [k, g] of groups) {
    if (g.titles.size < MIN_ANSWERS) continue;
    const byValue = new Map<number, { text: string; ids: Set<string> }>();
    for (const { content_item_id, mention } of g.mentions) {
      const v = byValue.get(mention.value) ?? byValue.set(mention.value, { text: mention.text, ids: new Set() }).get(mention.value)!;
      v.ids.add(content_item_id);
    }
    const values = [...byValue.entries()].map(([value, v]) => ({ text: v.text, value, answers: v.ids.size })).sort((a, b) => b.answers - a.answers || a.value - b.value);
    const seen = new Set<string>();
    const examples = g.mentions
      .filter((m) => !seen.has(m.content_item_id) && seen.add(m.content_item_id))
      .slice(0, 3)
      .map((m) => ({ content_item_id: m.content_item_id, title: g.titles.get(m.content_item_id) ?? "", context: wholeWords(m.mention), trust_status: trust.get(m.content_item_id) ?? "" }));
    proposals.push({ key: k, label: proposalLabel(k), unit: g.unit, answers: g.titles.size, values, examples });
    mentions.set(k, g.mentions);
  }
  proposals.sort((a, b) => b.answers - a.answers || a.label.localeCompare(b.label));
  const out = { at: Date.now(), proposals: proposals.slice(0, MAX_PROPOSALS), mentions };
  scans.set(key, out);
  return out;
}

/** Facts the library states often that the registry doesn't hold, most-stated first. */
export function factProposals(db: Db): FactProposal[] {
  return scan(db).proposals;
}

/** Every figure of one proposal, for reading those answers against the fact once it is added. */
export function proposalMentions(db: Db, key: string): ProposalMention[] {
  return scan(db).mentions.get(key) ?? [];
}

/** After the registry or the dismissals change, the next read scans again. */
export function forgetProposals(db: Db): void {
  scans.delete(rawClient(db));
}

export function dismissProposal(db: Db, input: { key: string; actor_id: string; reason?: string }): { ok: boolean; message: string } {
  if (!input.actor_id.trim()) return { ok: false, message: "A named person dismisses a proposal." };
  if (!input.key.trim()) return { ok: false, message: "No proposal named." };
  recordEvent(db, { correlation_id: randomUUID(), event_type: "fact.proposal_dismissed", actor_type: "user", actor_id: input.actor_id, related_object_type: "fact_proposal", related_object_id: input.key, reason: input.reason, metadata: { key: input.key } });
  forgetProposals(db);
  return { ok: true, message: `Dismissed ${proposalLabel(input.key)}. It won't be proposed again.` };
}

/**
 * A proposal made a fact: the person names it, gives the value they vouch for and where it comes
 * from. The answers that state it are read against it at once (fact-links.ts linkNewFact), so the
 * registry shows how many agree before anyone runs the facts check.
 */
export function adoptProposal(db: Db, input: { key: string; label: string; value_text: string; where: string; owner_id: string | null; actor_id: string }): FactActResult {
  const mentions = proposalMentions(db, input.key);
  // The unit the number check pairs figures by: "employees", "%", or a scale ("12 million calls" reads as million).
  const added = addFact(db, { label: input.label, value_text: input.value_text, unit: mentions[0]?.mention.unit ?? null, where: input.where, owner_id: input.owner_id, actor_id: input.actor_id });
  if (!added.ok || !added.fact_id) return added;
  forgetProposals(db);
  const fact = db.select().from(facts_registry).where(eq(facts_registry.fact_id, added.fact_id)).get()!;
  const candidate = [{ label: fact.label, fact, superseded: null }];
  const linked = linkNewFact(db, fact, mentions.filter((m) => candidatesFor(m.mention, candidate).length > 0));
  const read = linked.answers ? ` ${linked.answers} library ${linked.answers === 1 ? "answer states" : "answers state"} it${linked.disagree ? `; ${linked.disagree} ${linked.disagree === 1 ? "disagrees" : "disagree"}` : ""}.` : "";
  return { ...added, message: `${added.message}${read}` };
}
