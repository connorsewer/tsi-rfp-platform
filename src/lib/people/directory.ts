import { and, eq, inArray, isNull, notInArray } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import type { RfpLifecycleState } from "@/lib/domain/enums";
import { domain_owners, people, requirements, rfp_opportunities, sme_questions, workflow_events } from "@/lib/domain/schema";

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

const isoDay = (d: Date) => d.toISOString().slice(0, 10);

/** Away through `away_until`, inclusive. */
export const isAway = (p: Pick<Contact, "away_until">, today: string) => !!p.away_until && p.away_until >= today;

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

/** The RFP's line of business, for `coverFor`. */
export function rfpLob(db: Db, rfp_id: string): string | null {
  return db.select({ lob: rfp_opportunities.line_of_business }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get()?.lob ?? null;
}

// ------------------------------------------------------------------ gaps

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
  /** SME questions still waiting on them. */
  sme_questions: number;
  /** Who takes their work: the backup on their subject area, when one is on file. */
  successor: Contact | null;
}

/** RFPs whose writing is over: a question there no longer needs an owner. */
const DONE_STATES: RfpLifecycleState[] = ["submitted", "awaiting_outcome", "no_pursue_closed", "won_closed", "lost_closed", "cancelled_closed", "withdrawn_closed"];

const areaKey = (r: Pick<OwnerRow, "domain" | "subdomain" | "line_of_business">) => `${r.domain}|${r.subdomain ?? ""}|${r.line_of_business ?? ""}`;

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

/**
 * People the list marked leaving (every ownership ended, none current) who still own open
 * questions or have SME questions waiting on them.
 */
export function leaversWithWork(db: Db): LeaverWork[] {
  const all = db.select().from(domain_owners).all();
  const current = new Set(all.filter((r) => !r.effective_to).map((r) => r.person_id));
  const leftIds = [...new Set(all.filter((r) => r.effective_to && !current.has(r.person_id)).map((r) => r.person_id))];
  if (!leftIds.length) return [];
  const roster = peopleById(db, leftIds);
  const out: LeaverWork[] = [];
  for (const id of leftIds) {
    const p = roster.get(id);
    if (!p) continue;
    const questions = db
      .select({ requirement_id: requirements.requirement_id, rfp_id: requirements.rfp_id })
      .from(requirements)
      .innerJoin(rfp_opportunities, eq(rfp_opportunities.rfp_id, requirements.rfp_id))
      .where(and(eq(requirements.proposed_domain_owner_id, id), eq(requirements.kind, "question"), notInArray(rfp_opportunities.lifecycle_state, DONE_STATES)))
      .all();
    const sme = db
      .select({ id: sme_questions.sme_question_id })
      .from(sme_questions)
      .where(and(eq(sme_questions.sme_person_id, id), notInArray(sme_questions.status, ["answered", "withdrawn"])))
      .all().length;
    if (!questions.length && !sme) continue;
    // Their successor: whoever now covers the first area they held.
    const theirs = all.find((r) => r.person_id === id && r.role_type === "primary") ?? all.find((r) => r.person_id === id);
    const cover = theirs ? coverFor(db, theirs.domain, { lob: theirs.line_of_business }) : null;
    out.push({ person_id: id, name: p.name, questions, sme_questions: sme, successor: cover?.ask ?? null });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * People the list marked leaving: every ownership they held has ended and none is current.
 * Keyed by lower-cased name, so files that name them (resumes, bios) can be matched.
 */
export function peopleWhoLeft(db: Db): Map<string, string> {
  const all = db.select().from(domain_owners).all();
  const current = new Set(all.filter((r) => !r.effective_to).map((r) => r.person_id));
  const ids = [...new Set(all.filter((r) => r.effective_to && !current.has(r.person_id)).map((r) => r.person_id))];
  return new Map([...peopleById(db, ids).values()].map((p) => [p.name.toLowerCase(), p.person_id] as const));
}

// ------------------------------------------------------------------ acts

export type DirectoryActResult = { ok: true; message: string } | { ok: false; message: string };

function logEvent(
  db: Db,
  e: { event_type: "person.away_set" | "domain_owner.named"; actor_id: string; previous_state: string | null; new_state: string | null; related_object_type: string; related_object_id: string; metadata: Record<string, unknown> },
) {
  db.insert(workflow_events)
    .values({ correlation_id: `directory-${crypto.randomUUID()}`, rfp_id: null, actor_type: "user", ...e })
    .run();
}

/** A person is away through a date, or back (`until: null`). One event under the actor's name. */
export function setAway(db: Db, input: { person_id: string; until: string | null; actor_id: string }, now: Date = new Date()): DirectoryActResult {
  if (!input.actor_id.trim()) return { ok: false, message: "A person has to make this change." };
  const p = db.select().from(people).where(eq(people.person_id, input.person_id)).get();
  if (!p) return { ok: false, message: "That person isn't in the roster." };
  const until = input.until?.trim() || null;
  if (until && !/^\d{4}-\d{2}-\d{2}$/.test(until)) return { ok: false, message: "Pick the last day they're away." };
  if (until && until < isoDay(now)) return { ok: false, message: "That day has passed. Pick the last day they're away." };
  if ((p.away_until ?? null) === until) return { ok: true, message: until ? `${p.name} is already away through then.` : `${p.name} isn't marked away.` };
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

/** A person names the owner or backup for a subject area that has none. */
export function nameSubjectPerson(
  db: Db,
  input: { domain: string; subject: string | null; line_of_business: string | null; role: "primary" | "backup"; person_id: string; actor_id: string },
): DirectoryActResult {
  if (!input.actor_id.trim()) return { ok: false, message: "A person has to make this change." };
  const p = db.select().from(people).where(eq(people.person_id, input.person_id)).get();
  if (!p) return { ok: false, message: "That person isn't in the roster." };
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

// ------------------------------------------------------------------ the page

export interface DirectoryArea {
  domain: string;
  subject: string | null;
  line_of_business: string | null;
  owner: Contact | null;
  backup: Contact | null;
}

export interface DirectoryPerson extends Contact {
  /** Subject areas they own or back up now. */
  owns: number;
  backs: number;
}

/** Audit T-10. The whole directory for Settings › People: every current area with its owner and backup, and everyone on it. */
export function directoryView(db: Db): { areas: DirectoryArea[]; people: DirectoryPerson[] } {
  const rows = currentRows(db);
  const roster = new Map(db.select().from(people).all().map((p) => [p.person_id, p] as const));
  const areas = new Map<string, DirectoryArea>();
  const owns = new Map<string, { owns: number; backs: number }>();
  for (const r of rows) {
    const p = roster.get(r.person_id);
    if (!p) continue;
    const k = areaKey(r);
    const a = areas.get(k) ?? { domain: r.domain, subject: r.subdomain, line_of_business: r.line_of_business, owner: null, backup: null };
    if (r.role_type === "primary" && !a.owner) a.owner = contact(p);
    if (r.role_type === "backup" && !a.backup) a.backup = contact(p);
    areas.set(k, a);
    const o = owns.get(p.person_id) ?? { owns: 0, backs: 0 };
    if (r.role_type === "primary") o.owns++;
    if (r.role_type === "backup") o.backs++;
    owns.set(p.person_id, o);
  }
  return {
    areas: [...areas.values()].sort((a, b) => a.domain.localeCompare(b.domain) || (a.subject ?? "").localeCompare(b.subject ?? "") || (a.line_of_business ?? "").localeCompare(b.line_of_business ?? "")),
    people: [...owns.entries()]
      .map(([id, o]) => ({ ...contact(roster.get(id)!), ...o }))
      .sort((a, b) => a.name.localeCompare(b.name)),
  };
}
