import { policy } from "@/config/policy";
import { and, eq, inArray, isNotNull, isNull, notInArray, sql } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { accounts, content_items, domain_owners, people, requirements, response_items, rfp_opportunities } from "@/lib/domain/schema";
import { coverFor, type SubjectCover } from "@/lib/people/directory";
import { assignContentOwner } from "./owner";
import { suggestionReason } from "./owner-reason";
import { rfpShortName } from "@/lib/rfp/short-name";
import { newBatchId } from "./bulk";
import { RETIRED_TRUST, isRetired } from "@/lib/domain/trust-sets";

/**
 * D-042. Who should own a library answer that has none: the expert the subject-area map names for
 * its topic and line of business (the same `coverFor` that routes expert questions), with that
 * person's backup. Responsive only records who wrote an answer (the proposal team), so the
 * suggestion comes from the map, not the export. A person confirms every suggestion, one entry
 * at a time or all of one person's at once; nothing is assigned on its own.
 */

/** Items drafting no longer uses don't need an owner. */

export interface OwnerSuggestion {
  person_id: string;
  name: string;
  department: string | null;
  backup: string | null;
  /** The map's subject area ("Information security: policies"), else the topic. */
  subject: string;
  domain: string;
  /**
   * How the match was made, so a person can judge it: the subject area the tagging pass read, the
   * entry's topic, or (an entry the library took from an RFP) the person who answered or approved it there.
   */
  basis: "subject" | "topic" | "rfp";
  /** With basis "rfp": the RFP, and whether they owned the question there or approved the answer. */
  rfp?: { name: string; how: "answered" | "approved" };
}

type Item = { id: string; title: string; trust_status: string; domains: string[]; lobs: string[]; subject: string | null; from_answer: string | null };
type Cover = (domain: string, lob: string | null, subject?: string | null) => SubjectCover;

/** D-045: the SME map subject the tagging pass read for an item, when it was sure enough. */
function subjectOf(metadata: unknown): string | null {
  const s = (metadata as { enrichment?: { subject_suggestion?: { value?: string; probability?: number } | null } } | null)?.enrichment?.subject_suggestion;
  return s?.value && s.value !== "none" && (s.probability ?? 0) >= policy.library.subject_accept.value ? s.value : null;
}

/**
 * The item's subject area first, when the tagging pass read one (D-045); else the first topic
 * whose owner (or backup, when that's all the map has) is on file.
 */
function suggestFor(item: Pick<Item, "domains" | "lobs" | "subject">, cover: Cover, subjectDomain: Map<string, string>): OwnerSuggestion | null {
  const lob = item.lobs.find((l) => l !== "OTHER") ?? null;
  const own = item.subject ? subjectDomain.get(item.subject) : undefined;
  const domains = own ? [own, ...item.domains.filter((d) => d !== own)] : item.domains;
  for (const domain of domains) {
    const c = cover(domain, lob, domain === own ? item.subject : null);
    const person = c.owner ?? c.backup;
    if (!person) continue;
    return {
      person_id: person.person_id,
      name: person.name,
      department: person.department,
      backup: c.owner && c.backup ? c.backup.name : null,
      subject: c.subject ?? domain,
      domain,
      basis: domain === own ? "subject" : "topic",
    };
  }
  return null;
}

function cachedCover(db: Db, now: Date): Cover {
  const cache = new Map<string, SubjectCover>();
  return (domain, lob, subject = null) => {
    const key = `${domain}|${lob ?? ""}|${subject ?? ""}`;
    let c = cache.get(key);
    if (!c) cache.set(key, (c = coverFor(db, domain, { lob, now, subject })));
    return c;
  };
}

/** Subject area -> its topic, from the SME map. */
function subjectDomains(db: Db): Map<string, string> {
  const rows = db.select({ domain: domain_owners.domain, subject: domain_owners.subdomain }).from(domain_owners).where(and(isNotNull(domain_owners.subdomain), isNull(domain_owners.effective_to))).all();
  return new Map(rows.map((r) => [r.subject!, r.domain]));
}

const ON_MAP_ROLES = ["primary", "backup", "approver"] as const;

/**
 * An entry the library took from an RFP answer (D-226 step 4) has two better leads than the map's
 * first name for its topic: who owned the question on that RFP, then who approved the answer. Either
 * is suggested only when the expert map has them for one of the entry's topics, so a writer who
 * drafted it (D-042: the proposal team isn't the expert) is never suggested on that alone.
 */
function fromRfp(db: Db, response_item_id: string, domains: string[]): OwnerSuggestion | null {
  if (!domains.length) return null;
  const a = db
    .select({ owner: requirements.proposed_domain_owner_id, approver: response_items.owner_approved_by, rfp_name: rfp_opportunities.rfp_name, issuer_name: rfp_opportunities.issuer_name, solicitation_number: rfp_opportunities.solicitation_number })
    .from(response_items)
    .innerJoin(requirements, eq(requirements.requirement_id, response_items.requirement_id))
    .innerJoin(rfp_opportunities, eq(rfp_opportunities.rfp_id, response_items.rfp_id))
    .where(eq(response_items.response_item_id, response_item_id))
    .get();
  if (!a) return null;
  const approver = a.approver ? db.select({ id: accounts.person_id }).from(accounts).where(eq(accounts.actor_id, a.approver)).get()?.id : undefined;
  const leads: Array<[string | null | undefined, "answered" | "approved"]> = [
    [a.owner, "answered"],
    [approver, "approved"],
  ];
  for (const [person_id, how] of leads) {
    if (!person_id) continue;
    const row = db
      .select({ domain: domain_owners.domain, subject: domain_owners.subdomain, name: people.name, department: people.department })
      .from(domain_owners)
      .innerJoin(people, eq(people.person_id, domain_owners.person_id))
      // On the map now, as the map reads it (an end date means they left); a primary row names the subject first.
      .where(and(eq(domain_owners.person_id, person_id), inArray(domain_owners.domain, domains), inArray(domain_owners.role_type, [...ON_MAP_ROLES]), isNull(domain_owners.effective_to)))
      .orderBy(sql`case ${domain_owners.role_type} when 'primary' then 0 when 'backup' then 1 else 2 end`, domain_owners.domain)
      .get();
    if (row) return { person_id, name: row.name, department: row.department, backup: null, subject: row.subject ?? row.domain, domain: row.domain, basis: "rfp", rfp: { name: rfpShortName(a), how } };
  }
  return null;
}

/** One suggestion per entry: the RFP's lead for an entry taken from an answer, else the map (D-042). */
function suggester(db: Db, now: Date): (item: Pick<Item, "domains" | "lobs" | "subject" | "from_answer">) => OwnerSuggestion | null {
  const cover = cachedCover(db, now);
  const subjects = subjectDomains(db);
  return (item) => (item.from_answer ? fromRfp(db, item.from_answer, item.domains) : null) ?? suggestFor(item, cover, subjects);
}


const fromAnswer = (origin: string | null | undefined, ref: string | null | undefined) => (origin === "rfp_answer" && ref ? ref : null);

function unowned(db: Db): Item[] {
  return db
    .select({ id: content_items.content_item_id, title: content_items.title, trust_status: content_items.trust_status, domains: content_items.domain_tags, lobs: content_items.line_of_business_tags, metadata: content_items.metadata, origin: content_items.origin, origin_ref: content_items.origin_ref })
    .from(content_items)
    // D-145: a folded copy follows the entry it was folded into; it is not an entry to own.
    .where(and(isNull(content_items.owner_id), notInArray(content_items.trust_status, [...RETIRED_TRUST]), sql`json_extract(${content_items.metadata}, '$.refine.duplicate_of') is null`))
    .all()
    .map(({ metadata, origin, origin_ref, ...r }) => ({ ...r, domains: r.domains ?? [], lobs: r.lobs ?? [], subject: subjectOf(metadata), from_answer: fromAnswer(origin, origin_ref) }));
}

/** The suggestion for one entry, or null when it has an owner or the map has nobody for its topics. */
export function suggestOwner(
  db: Db,
  item: { owner_id: string | null; trust_status: string; domain_tags: string[] | null; line_of_business_tags: string[] | null; metadata?: unknown; origin?: string | null; origin_ref?: string | null },
  now = new Date(),
): OwnerSuggestion | null {
  if (item.owner_id || isRetired(item.trust_status)) return null;
  return suggester(db, now)({ domains: item.domain_tags ?? [], lobs: item.line_of_business_tags ?? [], subject: subjectOf(item.metadata), from_answer: fromAnswer(item.origin, item.origin_ref) });
}

export interface SuggestedOwnerGroup {
  person_id: string;
  name: string;
  department: string | null;
  backups: string[];
  subjects: string[];
  count: number;
  /** The first few entries, with their trust: an unreviewed import's title is its document's words. */
  examples: Array<{ title: string; trust_status: string }>;
}

export interface OwnerSuggestions {
  groups: SuggestedOwnerGroup[];
  suggested: number;
  /** Unowned entries with no topic yet (the tagging pass adds topics). */
  no_topic: number;
  /** Topics with an entry but nobody on the map, e.g. { pricing: 67 }. */
  uncovered: Record<string, number>;
}

/** One unowned entry the map matched, with the expert and how the match was made (D-510 downloads read these). */
export interface SuggestedOwnerRow {
  id: string;
  title: string;
  trust_status: string;
  person_id: string;
  name: string;
  department: string | null;
  backup: string | null;
  subject: string;
  /** How the match was made, in words: the subject area, the topic, or the RFP the person answered or approved it on. */
  how: string;
}

/** Every unowned entry in one pass: the ones the map matches, the topics nobody covers, and the entries with no topic yet. */
export function suggestedOwnerRows(db: Db, now = new Date()): { entries: SuggestedOwnerRow[]; uncovered: Record<string, number>; no_topic: number } {
  const suggest = suggester(db, now);
  const out = { entries: [] as SuggestedOwnerRow[], uncovered: {} as Record<string, number>, no_topic: 0 };
  for (const item of unowned(db)) {
    if (!item.domains.length && !item.subject) {
      out.no_topic++;
      continue;
    }
    const s = suggest(item);
    if (!s) {
      for (const d of item.domains) out.uncovered[d] = (out.uncovered[d] ?? 0) + 1;
      continue;
    }
    const how = s.basis === "rfp" && s.rfp ? `${s.rfp.how === "answered" ? "Answered it" : "Approved it"} on ${s.rfp.name}` : s.basis === "subject" ? "Subject area" : "Topic";
    out.entries.push({ id: item.id, title: item.title, trust_status: item.trust_status, person_id: s.person_id, name: s.name, department: s.department, backup: s.backup, subject: s.subject, how });
  }
  return out;
}

export function ownerSuggestions(db: Db, now = new Date()): OwnerSuggestions {
  const { entries, uncovered, no_topic } = suggestedOwnerRows(db, now);
  const byPerson = new Map<string, SuggestedOwnerGroup>();
  for (const e of entries) {
    const g = byPerson.get(e.person_id) ?? { person_id: e.person_id, name: e.name, department: e.department, backups: [], subjects: [], count: 0, examples: [] };
    g.count++;
    if (e.backup && !g.backups.includes(e.backup)) g.backups.push(e.backup);
    if (!g.subjects.includes(e.subject)) g.subjects.push(e.subject);
    if (g.examples.length < 3) g.examples.push({ title: e.title, trust_status: e.trust_status });
    byPerson.set(e.person_id, g);
  }
  const groups = [...byPerson.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  return { groups, suggested: entries.length, no_topic, uncovered };
}

export interface SuggestedEntry {
  id: string;
  title: string;
  subject: string;
  domain: string;
  basis: OwnerSuggestion["basis"];
  rfp?: OwnerSuggestion["rfp"];
}

/** The entries behind one person's suggestion, with what each matched on, so a person can check them before assigning. */
export function suggestedEntries(db: Db, person_id: string, now = new Date()): SuggestedEntry[] {
  const suggest = suggester(db, now);
  const out: SuggestedEntry[] = [];
  for (const item of unowned(db)) {
    const s = suggest(item);
    if (s?.person_id === person_id) out.push({ id: item.id, title: item.title, subject: s.subject, domain: s.domain, basis: s.basis, rfp: s.rfp });
  }
  return out.sort((a, b) => a.subject.localeCompare(b.subject) || a.title.localeCompare(b.title));
}

/**
 * A person accepts one SME's current suggestions: all of them, or only the entries they left
 * ticked. Each assignment goes on the record under them, as one bulk batch, so the toast's
 * Undo reverses them through the bulk undo path.
 */
export function acceptOwnerSuggestions(
  db: Db,
  input: { person_id: string; actor_id: string; content_item_ids?: string[]; now?: Date },
): { ok: true; assigned: number; batch_id: string } | { ok: false; message: string } {
  if (!input.actor_id.trim()) return { ok: false, message: "A person has to make this change." };
  if (input.content_item_ids && !input.content_item_ids.length) return { ok: false, message: "Choose at least one entry." };
  const only = input.content_item_ids ? new Set(input.content_item_ids) : null;
  const suggest = suggester(db, input.now ?? new Date());
  const batch_id = newBatchId();
  let assigned = 0;
  db.transaction(() => {
    for (const item of unowned(db)) {
      if (only && !only.has(item.id)) continue;
      const s = suggest(item);
      if (s?.person_id !== input.person_id) continue;
      const r = assignContentOwner(db, { content_item_id: item.id, owner_id: s.person_id, actor_id: input.actor_id, reason: suggestionReason(s), batch_id });
      if (r.ok) assigned++;
    }
  });
  return assigned ? { ok: true, assigned, batch_id } : { ok: false, message: "Nothing left to assign to them." };
}

/** Every unowned entry the map has someone for, with that person: what "Assign all" would do. */
export function everySuggested(db: Db, now = new Date()): Array<{ id: string; title: string; person_id: string; name: string }> {
  const suggest = suggester(db, now);
  const out: Array<{ id: string; title: string; person_id: string; name: string }> = [];
  for (const item of unowned(db)) {
    const s = suggest(item);
    if (s) out.push({ id: item.id, title: item.title, person_id: s.person_id, name: s.name });
  }
  return out;
}

/**
 * B6. A person accepts every expert's current suggestions in one press: the same assignments
 * the per-expert rows make, under the actor and as one bulk batch, so one Undo takes them all back.
 */
export function acceptEveryOwnerSuggestion(db: Db, input: { actor_id: string; now?: Date }): { ok: true; assigned: number; people: number; batch_id: string } | { ok: false; message: string } {
  if (!input.actor_id.trim()) return { ok: false, message: "A person has to make this change." };
  const suggest = suggester(db, input.now ?? new Date());
  const batch_id = newBatchId();
  const people = new Set<string>();
  let assigned = 0;
  db.transaction(() => {
    for (const item of unowned(db)) {
      const s = suggest(item);
      if (!s) continue;
      const r = assignContentOwner(db, { content_item_id: item.id, owner_id: s.person_id, actor_id: input.actor_id, reason: suggestionReason(s), batch_id });
      if (r.ok) {
        assigned++;
        people.add(s.person_id);
      }
    }
  });
  return assigned ? { ok: true, assigned, people: people.size, batch_id } : { ok: false, message: "Every entry the expert map covers has an owner." };
}

/**
 * B6: whom "Have <owner> confirm" goes to on an entry. The owner, when they are on the People
 * list and aren't the person looking; an owner records the decision themselves.
 */
export function askOwner(owner_id: string | null | undefined, viewer_id: string, roster: Map<string, string>): { id: string; name: string } | null {
  if (!owner_id || owner_id === viewer_id) return null;
  const name = roster.get(owner_id);
  return name ? { id: owner_id, name } : null;
}

/** Whether anyone is on the expert map now, so an empty By expert card can say which empty it is. */
export function anyoneOnMap(db: Db): boolean {
  return !!db.select({ id: domain_owners.domain_owner_id }).from(domain_owners).where(isNull(domain_owners.effective_to)).get();
}
