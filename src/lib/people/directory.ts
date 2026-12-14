import { and, desc, eq, inArray, isNull, notInArray, sql } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { CONTENT_DOMAIN_KEYWORDS } from "@/lib/retrieve/domains";
import { DRAFTING_SPEED, type DraftingSpeed, type RfpLifecycleState, type WorkflowEventType } from "@/lib/domain/enums";
import { accounts, domain_owners, people, requirements, rfp_opportunities, sme_questions, workflow_events } from "@/lib/domain/schema";
import { DONE_STATES, states } from "@/lib/rfp/lifecycle";
import { notPractice } from "@/lib/tour/practice-scope";
import { dayInZone, teamZone } from "@/lib/time/zone";
import { recordEvent } from "@/lib/domain/events";
import { sameEmail } from "./email";
import { emailIs } from "./email-sql";

/**
 * D-022. The SME directory as the subject-area-first list reads it: subject area, then
 * department and team, then the person, each owner with a backup. The rows are the ones the
 * SME import writes (`domain_owners`, subject area in `subdomain`); this module reads them
 * for routing and names the gaps. Nothing here contacts anyone.
 */

export interface Contact {
  person_id: string;
  name: string;
  title: string | null;
  /** "Finance / Pricing Team" from the subject-area list. */
  department: string | null;
  phone: string | null;
  email: string | null;
  away_until: string | null;
}

export interface SubjectCover {
  domain: string;
  /** The subject area as the list names it ("Pricing: rate cards"), else null for a domain-wide owner. */
  subject: string | null;
  owner: Contact | null;
  backup: Contact | null;
  /** Who a question goes to today: the owner, or the backup while the owner is away. */
  ask: Contact | null;
  why: "owner" | "owner_away" | "backup_only" | "none";
}

type OwnerRow = typeof domain_owners.$inferSelect;
type PersonRow = typeof people.$inferSelect;

/** The day on TSI's clock, the same one the expert-question list and due dates use. */
const isoDay = (d: Date) => dayInZone(d, teamZone());

/** A person as the owner, lead and writer pickers list them. */
export interface PickPerson {
  person_id: string;
  name: string;
  /** Has a working writer or super admin sign-in: who the writer pickers offer. */
  writes: boolean;
}

/** A working writer or super admin sign-in: the writing team, and who the writer pickers offer. */
const writes = () => sql<number>`coalesce(${accounts.role} in ('writer', 'super_admin') and ${accounts.turned_off_at} is null, 0)`.mapWith(Boolean);

/** Everyone on People, in name order (Nikki, 10-07), marked with who can write. */
export function pickerRoster(db: Db): PickPerson[] {
  return db
    .select({
      person_id: people.person_id,
      name: people.name,
      writes: writes(),
    })
    .from(people)
    .leftJoin(accounts, eq(accounts.person_id, people.person_id))
    .all()
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
}

/** D-614. Whether this person is on the writing team, by the same rule the writer pickers use. */
export function onWritingTeam(db: Db, person_id: string): boolean {
  return !!db.select({ writes: writes() }).from(people).leftJoin(accounts, eq(accounts.person_id, people.person_id)).where(eq(people.person_id, person_id)).get()?.writes;
}

/** Away through `away_until`, inclusive. */
export const isAway = (p: Pick<Contact, "away_until">, today: string) => !!p.away_until && p.away_until >= today;

/** "Oct 14": a day as People shows who is away. */
export const shortDay = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

/** Why an expert question cannot go to this person now, or null when it can. */
export type NotAskable = { why: "gone" } | { why: "away"; until: string };

/**
 * D-614. The one rule for who can be asked an expert question, whether it is drafted to them or
 * passed to them: someone on People whose sign-in, if they have one, is not turned off, and who
 * is not away today. Experts with no sign-in answer on their link, so no sign-in is fine.
 */
export function notAskable(db: Db, person_id: string, now: Date = new Date()): NotAskable | null {
  const person = db.select().from(people).where(eq(people.person_id, person_id)).get();
  if (!person) return { why: "gone" };
  const off = db.select({ at: accounts.turned_off_at }).from(accounts).where(eq(accounts.person_id, person_id)).get()?.at;
  if (off) return { why: "gone" };
  if (isAway(person, isoDay(now))) return { why: "away", until: person.away_until! };
  return null;
}

/** One person's name and how to reach them, or null when they are not on People. */
export function contactOf(db: Db, person_id: string): Contact | null {
  const p = db.select().from(people).where(eq(people.person_id, person_id)).get();
  return p ? contact(p) : null;
}

const contact = (p: PersonRow): Contact => ({
  person_id: p.person_id,
  name: p.name,
  title: p.title,
  department: p.department,
  phone: p.phone,
  email: p.email,
  away_until: p.away_until,
});

/** Rows for the RFP's line of business first, then rows for every line, then the rest. */
function byLob<T extends Pick<OwnerRow, "line_of_business">>(rows: T[], lob: string | null | undefined): T[] {
  const rank = (r: T) => (lob && r.line_of_business === lob ? 0 : r.line_of_business === null ? 1 : 2);
  return [...rows].sort((a, b) => rank(a) - rank(b));
}

function currentRows(db: Db, domain?: string): OwnerRow[] {
  return db
    .select()
    .from(domain_owners)
    .where(domain ? and(eq(domain_owners.domain, domain), isNull(domain_owners.effective_to)) : isNull(domain_owners.effective_to))
    .all();
}

function peopleById(db: Db, ids: string[]): Map<string, PersonRow> {
  if (!ids.length) return new Map();
  return new Map(db.select().from(people).where(inArray(people.person_id, [...new Set(ids)])).all().map((p) => [p.person_id, p] as const));
}

/**
 * Who covers a domain for an RFP's line of business: its primary owner and that owner's backup
 * (same subject area first). An owner who is away hands the question to the backup; a domain
 * with only a backup on file goes to the backup.
 */
export function coverFor(db: Db, domain: string, opts: { lob?: string | null; now?: Date; subject?: string | null } = {}): SubjectCover {
  const today = isoDay(opts.now ?? new Date());
  const all = currentRows(db, domain);
  // D-045: a subject area known for the item narrows the domain to that subject's people, when the map has any.
  const inSubject = opts.subject ? all.filter((r) => r.subdomain === opts.subject) : [];
  const rows = inSubject.some((r) => r.role_type === "primary") ? [...inSubject, ...all.filter((r) => r.role_type === "backup" && !inSubject.includes(r))] : all;
  const roster = peopleById(db, rows.map((r) => r.person_id));
  const primary = byLob(rows.filter((r) => r.role_type === "primary" && roster.has(r.person_id)), opts.lob)[0];
  const backups = byLob(rows.filter((r) => r.role_type === "backup" && roster.has(r.person_id) && r.person_id !== primary?.person_id), opts.lob);
  const backupRow = (primary && backups.find((b) => (b.subdomain ?? null) === (primary.subdomain ?? null))) ?? backups[0];
  const owner = primary ? contact(roster.get(primary.person_id)!) : null;
  const backup = backupRow ? contact(roster.get(backupRow.person_id)!) : null;
  const subject = primary?.subdomain ?? backupRow?.subdomain ?? null;
  if (owner && !isAway(owner, today)) return { domain, subject, owner, backup, ask: owner, why: "owner" };
  if (owner && backup && !isAway(backup, today)) return { domain, subject, owner, backup, ask: backup, why: "owner_away" };
  if (owner) return { domain, subject, owner, backup, ask: owner, why: "owner" };
  if (backup) return { domain, subject, owner, backup, ask: backup, why: "backup_only" };
  return { domain, subject: null, owner: null, backup: null, ask: null, why: "none" };
}

export function rfpLob(db: Db, rfp_id: string): string | null {
  return db.select({ lob: rfp_opportunities.line_of_business }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get()?.lob ?? null;
}


export interface DirectoryGap {
  domain: string;
  subject: string | null;
  line_of_business: string | null;
  need: "owner" | "backup";
  /** The current owner, when the gap is a missing backup. */
  owner: string | null;
  /** People whose ownership here ended because the list marked them leaving. */
  left: string[];
}

export interface LeaverWork {
  person_id: string;
  name: string;
  /** Open questions (no approved answer yet) that still name them as owner. */
  questions: Array<{ requirement_id: string; rfp_id: string }>;
  /** expert questions still waiting on them. */
  sme_questions: number;
  /** D-509: requirements on open RFPs a person chose them as expert for. */
  expert_rows: Array<{ requirement_id: string; rfp_id: string }>;
  /** Who takes their work: the backup on their subject area, when one is on file. */
  successor: Contact | null;
}

/** RFPs whose writing is over: a question there no longer needs an owner. */
const DONE: RfpLifecycleState[] = states(DONE_STATES);

/** A subject area: its topic, subject and line. Every writer of `domain_owners` keys an area this way. */
export const areaKey = (r: Pick<OwnerRow, "domain" | "subdomain" | "line_of_business">) => `${r.domain}|${r.subdomain ?? ""}|${r.line_of_business ?? ""}`;

/**
 * Subject areas with no current owner (including ones whose owner left) and owned areas with
 * no backup. Only areas that route RFP work count: a row exists only when the list placed the
 * area under a library domain.
 */
export function directoryGaps(db: Db): DirectoryGap[] {
  const all = db.select().from(domain_owners).all();
  const roster = peopleById(db, all.map((r) => r.person_id));
  const areas = new Map<string, { domain: string; subject: string | null; lob: string | null; rows: OwnerRow[] }>();
  for (const r of all) {
    const k = areaKey(r);
    const a = areas.get(k) ?? { domain: r.domain, subject: r.subdomain, lob: r.line_of_business, rows: [] };
    a.rows.push(r);
    areas.set(k, a);
  }
  const gaps: DirectoryGap[] = [];
  for (const a of areas.values()) {
    const current = a.rows.filter((r) => !r.effective_to);
    const primary = current.find((r) => r.role_type === "primary");
    const hasBackup = current.some((r) => r.role_type === "backup");
    const left = [...new Set(a.rows.filter((r) => r.effective_to && !current.some((c) => c.person_id === r.person_id)).map((r) => roster.get(r.person_id)?.name).filter((n): n is string => !!n))];
    const base = { domain: a.domain, subject: a.subject, line_of_business: a.lob, left };
    if (!primary) gaps.push({ ...base, need: "owner", owner: null });
    else if (!hasBackup) gaps.push({ ...base, need: "backup", owner: roster.get(primary.person_id)?.name ?? null });
  }
  const label = (g: DirectoryGap) => `${g.subject ?? g.domain}`;
  return gaps.sort((a, b) => (a.need === b.need ? label(a).localeCompare(label(b)) : a.need === "owner" ? -1 : 1));
}

/** Who the list marked leaving: every ownership they held has ended and none is current. */
export function whoLeft(rows: readonly Pick<OwnerRow, "person_id" | "effective_to">[]): string[] {
  const current = new Set(rows.filter((r) => !r.effective_to).map((r) => r.person_id));
  return [...new Set(rows.filter((r) => r.effective_to && !current.has(r.person_id)).map((r) => r.person_id))];
}

/**
 * People the list marked leaving who still own open
 * questions or have expert questions waiting on them.
 */
export function leaversWithWork(db: Db): LeaverWork[] {
  const all = db.select().from(domain_owners).all();
  const leftIds = whoLeft(all);
  if (!leftIds.length) return [];
  const roster = peopleById(db, leftIds);
  // D-614: a question's owner is a person id, or the sign-in id of a writer who took it themself, so both name the leaver.
  const personOf = new Map<string, string>(leftIds.map((id) => [id, id] as const));
  for (const a of db.select({ actor_id: accounts.actor_id, person_id: accounts.person_id }).from(accounts).where(inArray(accounts.person_id, leftIds)).all()) personOf.set(a.actor_id, a.person_id);
  // One read each for everyone who left, grouped by person, rather than two per person.
  const questionsBy = new Map<string, Array<{ requirement_id: string; rfp_id: string }>>();
  for (const { owner, ...q } of db
    .select({ owner: requirements.proposed_domain_owner_id, requirement_id: requirements.requirement_id, rfp_id: requirements.rfp_id })
    .from(requirements)
    .innerJoin(rfp_opportunities, eq(rfp_opportunities.rfp_id, requirements.rfp_id))
    // D-132: practice RFPs stay out of a leaver's work.
    .where(and(inArray(requirements.proposed_domain_owner_id, [...personOf.keys()]), eq(requirements.kind, "question"), notInArray(rfp_opportunities.lifecycle_state, DONE), notPractice(requirements.rfp_id)))
    .all()) {
    const who = personOf.get(owner!)!;
    (questionsBy.get(who) ?? questionsBy.set(who, []).get(who)!).push(q);
  }
  const expertBy = new Map<string, Array<{ requirement_id: string; rfp_id: string }>>();
  for (const { expert, ...r } of db
    .select({ expert: requirements.expert_person_id, requirement_id: requirements.requirement_id, rfp_id: requirements.rfp_id })
    .from(requirements)
    .innerJoin(rfp_opportunities, eq(rfp_opportunities.rfp_id, requirements.rfp_id))
    .where(and(inArray(requirements.expert_person_id, leftIds), notInArray(rfp_opportunities.lifecycle_state, DONE), notPractice(requirements.rfp_id)))
    .all())
    (expertBy.get(expert!) ?? expertBy.set(expert!, []).get(expert!)!).push(r);
  const smeBy = new Map<string, number>();
  for (const { person } of db
    .select({ person: sme_questions.sme_person_id })
    .from(sme_questions)
    .where(and(inArray(sme_questions.sme_person_id, leftIds), notInArray(sme_questions.status, ["answered", "withdrawn"]), notPractice(sme_questions.rfp_id)))
    .all())
    smeBy.set(person!, (smeBy.get(person!) ?? 0) + 1);
  const out: LeaverWork[] = [];
  for (const id of leftIds) {
    const p = roster.get(id);
    if (!p) continue;
    const questions = questionsBy.get(id) ?? [];
    const sme = smeBy.get(id) ?? 0;
    const expert_rows = expertBy.get(id) ?? [];
    if (!questions.length && !sme && !expert_rows.length) continue;
    // Their successor: whoever now covers the first area they held.
    const theirs = all.find((r) => r.person_id === id && r.role_type === "primary") ?? all.find((r) => r.person_id === id);
    out.push({ person_id: id, name: p.name, questions, sme_questions: sme, expert_rows, successor: theirs ? successorFor(db, theirs) : null });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * D-614. Who takes a leaver's work: that subject area's owner now, else its backup. Only an area with neither falls
 * back to whoever covers the topic, so the work never goes to another subject area's expert while its own has someone.
 */
function successorFor(db: Db, held: OwnerRow): Contact | null {
  const area = currentRows(db, held.domain).filter((r) => sameArea(r, { domain: held.domain, subject: held.subdomain, line_of_business: held.line_of_business }));
  const row = area.find((r) => r.role_type === "primary") ?? area.find((r) => r.role_type === "backup");
  const p = row ? peopleById(db, [row.person_id]).get(row.person_id) : null;
  return p ? contact(p) : (coverFor(db, held.domain, { lob: held.line_of_business, subject: held.subdomain }).ask ?? null);
}

/**
 * People the list marked leaving (`whoLeft`), keyed by lower-cased name, so files that name them (resumes, bios) can be matched.
 */
export function peopleWhoLeft(db: Db): Map<string, string> {
  return new Map([...peopleById(db, whoLeft(db.select().from(domain_owners).all())).values()].map((p) => [p.name.toLowerCase(), p.person_id] as const));
}


export type DirectoryActResult = { ok: true; message: string } | { ok: false; message: string };

function logEvent(
  db: Db,
  e: { event_type: WorkflowEventType; actor_id: string; previous_state: string | null; new_state: string | null; related_object_type: string; related_object_id: string; metadata: Record<string, unknown> },
) {
  recordEvent(db, { correlation_id: `directory-${crypto.randomUUID()}`, rfp_id: null, actor_type: "user", ...e });
}

/** A person is away through a date, or back (`until: null`). One event under the actor's name. */
export function setAway(db: Db, input: { person_id: string; until: string | null; actor_id: string }, now: Date = new Date()): DirectoryActResult {
  if (!input.actor_id.trim()) return { ok: false, message: "A person has to make this change." };
  const p = db.select().from(people).where(eq(people.person_id, input.person_id)).get();
  if (!p) return { ok: false, message: "That person is not in the roster." };
  const until = input.until?.trim() || null;
  if (until && !/^\d{4}-\d{2}-\d{2}$/.test(until)) return { ok: false, message: "Choose the last day they are away." };
  if (until && until < isoDay(now)) return { ok: false, message: "That day has passed. Choose the last day they are away." };
  if ((p.away_until ?? null) === until) return { ok: true, message: until ? `${p.name} is already away through then.` : `${p.name} is not marked away.` };
  db.update(people).set({ away_until: until }).where(eq(people.person_id, p.person_id)).run();
  logEvent(db, {
    event_type: "person.away_set",
    actor_id: input.actor_id,
    previous_state: p.away_until,
    new_state: until,
    related_object_type: "person",
    related_object_id: p.person_id,
    metadata: { name: p.name },
  });
  return { ok: true, message: until ? `${p.name} is away through ${until}. Their questions go to the backup.` : `${p.name} is back.` };
}

export function nameSubjectPerson(
  db: Db,
  input: { domain: string; subject: string | null; line_of_business: string | null; role: "primary" | "backup"; person_id: string; actor_id: string },
): DirectoryActResult {
  if (!input.actor_id.trim()) return { ok: false, message: "A person has to make this change." };
  const p = db.select().from(people).where(eq(people.person_id, input.person_id)).get();
  if (!p) return { ok: false, message: "That person is not in the roster." };
  const area = currentRows(db, input.domain).filter((r) => (r.subdomain ?? null) === (input.subject ?? null) && (r.line_of_business ?? null) === (input.line_of_business ?? null));
  if (area.some((r) => r.role_type === input.role)) return { ok: false, message: `That subject area already has ${input.role === "primary" ? "an owner" : "a backup"}. Reload to see it.` };
  if (area.some((r) => r.person_id === p.person_id && (r.role_type === "primary" || r.role_type === "backup"))) return { ok: false, message: `${p.name} already covers it. Pick someone else.` };
  const row = db
    .insert(domain_owners)
    .values({ person_id: p.person_id, domain: input.domain, subdomain: input.subject, line_of_business: input.line_of_business as OwnerRow["line_of_business"], role_type: input.role })
    .returning()
    .get();
  logEvent(db, {
    event_type: "domain_owner.named",
    actor_id: input.actor_id,
    previous_state: null,
    new_state: input.role,
    related_object_type: "domain_owner",
    related_object_id: row.domain_owner_id,
    metadata: { domain: input.domain, subject: input.subject, person_id: p.person_id, name: p.name, role: input.role },
  });
  const what = input.subject ?? input.domain.replace(/_/g, " ");
  return { ok: true, message: `${p.name} is now the ${input.role === "primary" ? "owner" : "backup"} for ${what}.` };
}


export interface PersonInput {
  name: string;
  title?: string | null;
  department?: string | null;
  email?: string | null;
  phone?: string | null;
  rfp_responsibility?: string | null;
  /** D-515. "standard" or "full"; left out, it stays as it is. Standard is stored as null. */
  drafting_speed?: string | null;
}

const PERSON_FIELDS = ["name", "title", "department", "email", "phone", "rfp_responsibility", "drafting_speed"] as const;

function cleanPerson(input: PersonInput, before?: { drafting_speed: DraftingSpeed | null }): { ok: true; value: Omit<Required<PersonInput>, "drafting_speed"> & { drafting_speed: DraftingSpeed | null } } | { ok: false; message: string } {
  const t = (v: string | null | undefined) => v?.trim().replace(/\s+/g, " ") || null;
  const speed = input.drafting_speed === undefined ? (before?.drafting_speed ?? null) : input.drafting_speed === "full" ? "full" : null;
  if (input.drafting_speed && !(DRAFTING_SPEED as readonly string[]).includes(input.drafting_speed)) return { ok: false, message: "Choose Standard or Full." };
  const value = { name: t(input.name) ?? "", title: t(input.title), department: t(input.department), email: t(input.email), phone: t(input.phone), rfp_responsibility: t(input.rfp_responsibility), drafting_speed: speed };
  if (!value.name) return { ok: false, message: "Give them a name." };
  if (value.name.length > 120) return { ok: false, message: "That name is too long." };
  if (value.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.email)) return { ok: false, message: "That email does not look right." };
  return { ok: true, value };
}

/** Someone new on the roster: they can own a subject area, an RFP, a question or a library answer. */
export function addPerson(db: Db, input: PersonInput & { actor_id: string }): DirectoryActResult & { person_id?: string } {
  if (!input.actor_id.trim()) return { ok: false, message: "A person has to make this change." };
  const c = cleanPerson(input);
  if (!c.ok) return c;
  const same = db.select().from(people).where(eq(people.name, c.value.name)).all();
  if (same.some((p) => !c.value.email || !p.email || sameEmail(p.email, c.value.email)))
    return { ok: false, message: `${c.value.name} is already on the list.` };
  const row = db.insert(people).values(c.value).returning().get();
  logEvent(db, { event_type: "person.added", actor_id: input.actor_id, previous_state: null, new_state: row.name, related_object_type: "person", related_object_id: row.person_id, metadata: { ...c.value } });
  return { ok: true, message: `${row.name} is on the list.`, person_id: row.person_id };
}

/** Whether someone other than `person_id` has an account under this email (sign-in's own match: case and spaces aside). */
function signsInWith(db: Db, email: string, person_id: string): boolean {
  return !!db
    .select({ id: people.person_id })
    .from(people)
    .innerJoin(accounts, eq(accounts.person_id, people.person_id))
    .where(and(emailIs(people.email, email), sql`${people.person_id} <> ${person_id}`))
    .get();
}

/** A person's details change in place. The event keeps what each field was. */
export function updatePerson(db: Db, input: PersonInput & { person_id: string; actor_id: string }): DirectoryActResult {
  if (!input.actor_id.trim()) return { ok: false, message: "A person has to make this change." };
  const p = db.select().from(people).where(eq(people.person_id, input.person_id)).get();
  if (!p) return { ok: false, message: "That person is not in the roster." };
  const c = cleanPerson(input, p);
  if (!c.ok) return c;
  const before: Record<string, string | null> = {};
  const after: Record<string, string | null> = {};
  for (const k of PERSON_FIELDS) {
    if ((p[k] ?? null) === c.value[k]) continue;
    before[k] = p[k] ?? null;
    after[k] = c.value[k];
  }
  if (!Object.keys(after).length) return { ok: true, message: "Nothing changed." };
  // Sign-in finds an account by its email, so no two accounts may share one.
  if (after.email && signsInWith(db, after.email, p.person_id)) return { ok: false, message: `Someone else signs in with ${after.email}.` };
  db.update(people).set(after).where(eq(people.person_id, p.person_id)).run();
  logEvent(db, { event_type: "person.updated", actor_id: input.actor_id, previous_state: p.name, new_state: c.value.name, related_object_type: "person", related_object_id: p.person_id, metadata: { before, after } });
  return { ok: true, message: `Saved ${c.value.name}.` };
}

/**
 * Someone has left: every subject area they own or back up ends today, so questions stop
 * routing to them. Their row stays (older records name them) and Today offers to move their
 * open questions to whoever covers the area now.
 */
export function markLeft(db: Db, input: { person_id: string; actor_id: string }, now: Date = new Date()): DirectoryActResult {
  if (!input.actor_id.trim()) return { ok: false, message: "A person has to make this change." };
  const p = db.select().from(people).where(eq(people.person_id, input.person_id)).get();
  if (!p) return { ok: false, message: "That person is not in the roster." };
  const rows = db.select().from(domain_owners).where(and(eq(domain_owners.person_id, p.person_id), isNull(domain_owners.effective_to))).all();
  if (!rows.length) return { ok: false, message: `${p.name} does not cover any subject area, so there is nothing to hand over.` };
  db.update(domain_owners).set({ effective_to: now.toISOString() }).where(inArray(domain_owners.domain_owner_id, rows.map((r) => r.domain_owner_id))).run();
  logEvent(db, { event_type: "person.left", actor_id: input.actor_id, previous_state: "current", new_state: "left", related_object_type: "person", related_object_id: p.person_id, metadata: { name: p.name, ended: rows.map((r) => r.domain_owner_id) } });
  const areas = rows.filter((r) => r.role_type === "primary").length;
  return { ok: true, message: `${p.name} is marked as left.${areas ? ` ${areas} ${areas === 1 ? "area needs" : "areas need"} a new owner.` : ""}` };
}

/** Undo a "left": the areas they held come back where nobody has taken their place since. */
export function markRejoined(db: Db, input: { person_id: string; actor_id: string }): DirectoryActResult {
  if (!input.actor_id.trim()) return { ok: false, message: "A person has to make this change." };
  const p = db.select().from(people).where(eq(people.person_id, input.person_id)).get();
  if (!p) return { ok: false, message: "That person is not in the roster." };
  const last = db
    .select()
    .from(workflow_events)
    .where(and(eq(workflow_events.event_type, "person.left"), eq(workflow_events.related_object_id, p.person_id)))
    .orderBy(desc(workflow_events.sequence))
    .get();
  const ended = ((last?.metadata as { ended?: string[] } | null)?.ended ?? []).filter(Boolean);
  const rows = ended.length ? db.select().from(domain_owners).where(inArray(domain_owners.domain_owner_id, ended)).all() : [];
  const current = currentRows(db);
  let back = 0;
  for (const r of rows) {
    if (!r.effective_to) continue;
    const taken = current.some((c) => areaKey(c) === areaKey(r) && c.role_type === r.role_type && (r.role_type === "primary" || r.role_type === "backup"));
    if (taken) continue;
    db.update(domain_owners).set({ effective_to: null }).where(eq(domain_owners.domain_owner_id, r.domain_owner_id)).run();
    back++;
  }
  logEvent(db, { event_type: "person.rejoined", actor_id: input.actor_id, previous_state: "left", new_state: "current", related_object_type: "person", related_object_id: p.person_id, metadata: { name: p.name, restored: back } });
  return { ok: true, message: back ? `${p.name} is back on ${back} ${back === 1 ? "area" : "areas"}.` : `${p.name} is back. Their old areas have new people, so name them where they fit.` };
}

export interface AreaKey {
  domain: string;
  subject: string | null;
  line_of_business: string | null;
}

const sameArea = (r: OwnerRow, a: AreaKey) => r.domain === a.domain && (r.subdomain ?? null) === (a.subject ?? null) && (r.line_of_business ?? null) === (a.line_of_business ?? null);
const areaName = (a: AreaKey) => a.subject ?? a.domain.replace(/_/g, " ");

/** A subject area's current rows (owner and backup), for an act that names it (WO-ask, slice D). */
export const areaRows = (db: Db, a: AreaKey): OwnerRow[] => currentRows(db, a.domain).filter((r) => sameArea(r, a));
/** Whether another current area under the same line already holds this name, as rename and add refuse. */
export const areaNameTaken = (db: Db, name: string, line_of_business: string | null, besides: readonly OwnerRow[] = []) =>
  currentRows(db).some((r) => !besides.some((b) => b.domain_owner_id === r.domain_owner_id) && (r.subdomain ?? "").toLowerCase() === name.toLowerCase() && (r.line_of_business ?? null) === (line_of_business ?? null));

/**
 * Change who owns or backs up a subject area, or clear the backup (`person_id: null`). Naming
 * the current backup as owner moves them up and leaves the backup open. The replaced row is
 * deleted, not ended: an ended row means the person left (the SME list's leaving mark and
 * "Mark as left" both end rows, and Today reads that), so the event keeps who held it instead.
 */
export function setAreaPerson(
  db: Db,
  input: AreaKey & { role: "primary" | "backup"; person_id: string | null; actor_id: string },
): DirectoryActResult {
  if (!input.actor_id.trim()) return { ok: false, message: "A person has to make this change." };
  if (!(input.domain in CONTENT_DOMAIN_KEYWORDS)) return { ok: false, message: "Choose a library topic." };
  const area = currentRows(db, input.domain).filter((r) => sameArea(r, input));
  const held = area.filter((r) => r.role_type === input.role);
  const p = input.person_id ? db.select().from(people).where(eq(people.person_id, input.person_id)).get() : null;
  if (input.person_id && !p) return { ok: false, message: "That person is not in the roster." };
  if (input.role === "primary" && !p) return { ok: false, message: "A subject area needs an owner. Remove the area instead." };
  if (p && held.length === 1 && held[0].person_id === p.person_id) return { ok: true, message: `${p.name} already ${input.role === "primary" ? "owns" : "backs up"} ${areaName(input)}.` };
  if (!p && !held.length) return { ok: true, message: `${areaName(input)} has no backup.` };
  const other = input.role === "primary" ? "backup" : "primary";
  if (p && input.role === "backup" && area.some((r) => r.role_type === other && r.person_id === p.person_id)) return { ok: false, message: `${p.name} owns ${areaName(input)}. Pick someone else as backup.` };
  const ending = [...held, ...(p ? area.filter((r) => r.role_type === other && r.person_id === p.person_id) : [])];
  if (ending.length) db.delete(domain_owners).where(inArray(domain_owners.domain_owner_id, ending.map((r) => r.domain_owner_id))).run();
  const row = p
    ? db.insert(domain_owners).values({ person_id: p.person_id, domain: input.domain, subdomain: input.subject, line_of_business: input.line_of_business as OwnerRow["line_of_business"], role_type: input.role }).returning().get()
    : null;
  const was = peopleById(db, held.map((r) => r.person_id));
  logEvent(db, {
    event_type: "domain_owner.changed",
    actor_id: input.actor_id,
    previous_state: [...was.values()].map((w) => w.name).join(", ") || null,
    new_state: p?.name ?? null,
    related_object_type: "domain_owner",
    related_object_id: row?.domain_owner_id ?? held[0].domain_owner_id,
    metadata: { domain: input.domain, subject: input.subject, line_of_business: input.line_of_business, role: input.role, person_id: p?.person_id ?? null, replaced: ending.map((r) => ({ person_id: r.person_id, role: r.role_type, since: r.effective_from })) },
  });
  const role = input.role === "primary" ? "owner" : "backup";
  return { ok: true, message: p ? `${p.name} is now the ${role} for ${areaName(input)}.` : `${areaName(input)} has no backup now.` };
}

export function addSubjectArea(db: Db, input: AreaKey & { owner_id: string; backup_id: string | null; actor_id: string }): DirectoryActResult {
  const subject = input.subject?.trim().replace(/\s+/g, " ") || null;
  if (!subject) return { ok: false, message: "Name the subject area." };
  if (!(input.domain in CONTENT_DOMAIN_KEYWORDS)) return { ok: false, message: "Choose a library topic." };
  if (!input.owner_id) return { ok: false, message: "Choose an owner." };
  if (input.backup_id && input.backup_id === input.owner_id) return { ok: false, message: "The backup has to be someone other than the owner." };
  const area = { domain: input.domain, subject, line_of_business: input.line_of_business || null };
  const clash = currentRows(db).find((r) => (r.subdomain ?? "").toLowerCase() === subject.toLowerCase() && (r.line_of_business ?? null) === area.line_of_business);
  if (clash) return { ok: false, message: `${subject} is already a subject area.` };
  const r = setAreaPerson(db, { ...area, role: "primary", person_id: input.owner_id, actor_id: input.actor_id });
  if (!r.ok || !input.backup_id) return r.ok ? { ok: true, message: `Added ${subject}.` } : r;
  const b = setAreaPerson(db, { ...area, role: "backup", person_id: input.backup_id, actor_id: input.actor_id });
  return b.ok ? { ok: true, message: `Added ${subject}.` } : b;
}

export function renameSubjectArea(db: Db, input: AreaKey & { to: string; actor_id: string }): DirectoryActResult {
  if (!input.actor_id.trim()) return { ok: false, message: "A person has to make this change." };
  const to = input.to.trim().replace(/\s+/g, " ");
  if (!to) return { ok: false, message: "Name the subject area." };
  const rows = currentRows(db, input.domain).filter((r) => sameArea(r, input));
  if (!rows.length) return { ok: false, message: "That subject area is not on the list any more. Reload to see." };
  if (to === input.subject) return { ok: true, message: "Nothing changed." };
  if (currentRows(db).some((r) => !rows.includes(r) && (r.subdomain ?? "").toLowerCase() === to.toLowerCase() && (r.line_of_business ?? null) === (input.line_of_business ?? null)))
    return { ok: false, message: `${to} is already a subject area.` };
  db.update(domain_owners).set({ subdomain: to }).where(inArray(domain_owners.domain_owner_id, rows.map((r) => r.domain_owner_id))).run();
  logEvent(db, { event_type: "subject_area.renamed", actor_id: input.actor_id, previous_state: input.subject, new_state: to, related_object_type: "subject_area", related_object_id: rows[0].domain_owner_id, metadata: { domain: input.domain, line_of_business: input.line_of_business, ids: rows.map((r) => r.domain_owner_id) } });
  return { ok: true, message: `Renamed to ${to}.` };
}

export function removeSubjectArea(db: Db, input: AreaKey & { actor_id: string }): DirectoryActResult {
  if (!input.actor_id.trim()) return { ok: false, message: "A person has to make this change." };
  const rows = currentRows(db, input.domain).filter((r) => sameArea(r, input));
  if (!rows.length) return { ok: false, message: "That subject area is not on the list any more. Reload to see." };
  db.delete(domain_owners).where(inArray(domain_owners.domain_owner_id, rows.map((r) => r.domain_owner_id))).run();
  logEvent(db, { event_type: "subject_area.removed", actor_id: input.actor_id, previous_state: areaName(input), new_state: null, related_object_type: "subject_area", related_object_id: rows[0].domain_owner_id, metadata: { domain: input.domain, subject: input.subject, line_of_business: input.line_of_business, held: rows.map((r) => ({ person_id: r.person_id, role: r.role_type, since: r.effective_from })) } });
  return { ok: true, message: `Removed ${areaName(input)}.` };
}


export interface DirectoryArea {
  domain: string;
  subject: string | null;
  line_of_business: string | null;
  owner: Contact | null;
  backup: Contact | null;
  /** People who covered it and left, while nobody has taken their place. */
  left: string[];
}

export interface DirectoryPerson extends Contact {
  rfp_responsibility: string | null;
  /** D-515. Null: Standard. */
  drafting_speed: DraftingSpeed | null;
  /** D-515. RFPs they are deal owner on; their drafting speed only matters when this is above 0. */
  deals: number;
  /** Subject areas they own or back up now. */
  owns: number;
  backs: number;
  /** Every area they held has ended and none is current. */
  left: boolean;
}

/**
 * The whole directory for Settings › People: every current area with its owner
 * and backup, every library topic (so a topic nobody covers still shows), and everyone on
 * the roster, including people who aren't on the SME list and people who left.
 */
export function directoryView(db: Db): { areas: DirectoryArea[]; people: DirectoryPerson[]; domains: string[] } {
  const all = db.select().from(domain_owners).all();
  const rows = all.filter((r) => !r.effective_to);
  const roster = new Map(db.select().from(people).all().map((p) => [p.person_id, p] as const));
  const areas = new Map<string, DirectoryArea>();
  const owns = new Map<string, { owns: number; backs: number }>();
  for (const r of rows) {
    const p = roster.get(r.person_id);
    if (!p) continue;
    const k = areaKey(r);
    const a = areas.get(k) ?? { domain: r.domain, subject: r.subdomain, line_of_business: r.line_of_business, owner: null, backup: null, left: [] };
    if (r.role_type === "primary" && !a.owner) a.owner = contact(p);
    if (r.role_type === "backup" && !a.backup) a.backup = contact(p);
    areas.set(k, a);
    const o = owns.get(p.person_id) ?? { owns: 0, backs: 0 };
    if (r.role_type === "primary") o.owns++;
    if (r.role_type === "backup") o.backs++;
    owns.set(p.person_id, o);
  }
  const deals = new Map(db.select({ id: rfp_opportunities.opportunity_owner_id, n: sql<number>`count(*)` }).from(rfp_opportunities).groupBy(rfp_opportunities.opportunity_owner_id).all().map((r) => [r.id, r.n] as const));
  const current = new Set(rows.map((r) => r.person_id));
  const gone = new Set(whoLeft(all));
  // An area whose people left stays on the page, empty, so it can be filled where it's seen.
  for (const r of all) {
    if (!r.effective_to || current.has(r.person_id) || (r.role_type !== "primary" && r.role_type !== "backup")) continue;
    const name = roster.get(r.person_id)?.name;
    const k = areaKey(r);
    const a = areas.get(k) ?? { domain: r.domain, subject: r.subdomain, line_of_business: r.line_of_business, owner: null, backup: null, left: [] };
    if (name && !a.left.includes(name) && !(r.role_type === "primary" ? a.owner : a.backup)) a.left.push(name);
    areas.set(k, a);
  }
  return {
    areas: [...areas.values()]
      .sort((a, b) => a.domain.localeCompare(b.domain) || (a.subject ?? "").localeCompare(b.subject ?? "") || (a.line_of_business ?? "").localeCompare(b.line_of_business ?? "")),
    people: [...roster.values()]
      .map((p) => ({ ...contact(p), rfp_responsibility: p.rfp_responsibility, drafting_speed: p.drafting_speed ?? null, deals: deals.get(p.person_id) ?? 0, owns: 0, backs: 0, ...owns.get(p.person_id), left: gone.has(p.person_id) }))
      .sort((a, b) => Number(a.left) - Number(b.left) || a.name.localeCompare(b.name)),
    domains: Object.keys(CONTENT_DOMAIN_KEYWORDS).sort(),
  };
}
