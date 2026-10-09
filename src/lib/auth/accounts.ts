import { createHash, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { and, count, eq, gt, isNull, sql } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import type { Tx } from "@/lib/domain/tx";
import type { WorkflowEventType } from "@/lib/domain/enums";
import { ACCOUNT_ROLE } from "@/lib/domain/enums";
import { accounts, people, sessions, workflow_events } from "@/lib/domain/schema";
import { recordEvent } from "@/lib/domain/events";
import { revokeKeysFor } from "@/lib/agent/keys";

/**
 * D-089. Per-person sign-in. A super admin invites someone from People; the one-time link lets
 * them set a password; signing in makes a session the cookie names. Nothing is emailed (AGENTS.md
 * rule 8): the admin copies the link, as with review links. Entra later only replaces how a
 * person proves it's them; accounts, roles and sessions stay.
 */
export type Role = (typeof ACCOUNT_ROLE)[number];

export const ROLE_LABEL: Record<Role, string> = { super_admin: "Super admin", writer: "Writer", viewer: "Viewer" };
export const ROLE_HINT: Record<Role, string> = {
  super_admin: "Everything, plus people, roles, policy and RFP details",
  writer: "RFP and Library work",
  viewer: "Sees everything, changes nothing",
};

export const INVITE_DAYS = 7;
export const SESSION_DAYS = 14;
export const MIN_PASSWORD = 12;

export interface Me {
  personId: string;
  actorId: string;
  name: string;
  email: string | null;
  role: Role;
}

export type AccountResult = { ok: true; message: string } | { ok: false; message: string };

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const digest = (s: string) => createHash("sha256").update(s).digest("hex");
const token = () => randomBytes(32).toString("base64url");
const days = (n: number, from: Date) => new Date(from.getTime() + n * 86_400_000).toISOString();

/** Only a path on this site, so a crafted link can't send someone elsewhere after signing in. */
export function safeNext(next: string | null | undefined): string {
  return next && next.startsWith("/") && !next.startsWith("//") && !next.startsWith("/\\") && !next.startsWith("/sign-in") ? next : "/today";
}

export function hashPassword(password: string): string {
  const salt = randomBytes(16);
  const key = scryptSync(password.normalize("NFC"), salt, 32);
  return `scrypt$${salt.toString("base64url")}$${key.toString("base64url")}`;
}

export function passwordOk(password: string, stored: string | null): boolean {
  const [kind, salt, key] = (stored ?? "").split("$");
  if (kind !== "scrypt" || !salt || !key) {
    // Same work either way, so a missing account and a wrong password take as long.
    scryptSync(password, "no-account", 32);
    return false;
  }
  const want = Buffer.from(key, "base64url");
  const got = scryptSync(password.normalize("NFC"), Buffer.from(salt, "base64url"), want.length);
  return timingSafeEqual(want, got);
}

export function passwordProblem(password: string): string | null {
  if (password.length < MIN_PASSWORD) return `Use at least ${MIN_PASSWORD} characters.`;
  if (password.length > 200) return "That password is too long.";
  return null;
}

/** `first.last`, the actor id convention (AGENTS.md). Accents fold; a clash takes a number. */
export function actorIdFor(db: Db, name: string): string {
  const parts = name
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/\(.*?\)/g, "")
    .toLowerCase()
    .replace(/[^a-z\s]/g, "")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  const base = parts.length > 1 ? `${parts[0]}.${parts[parts.length - 1]}` : `${parts[0] ?? "person"}.tsi`;
  const taken = new Set(db.select({ a: accounts.actor_id }).from(accounts).all().map((r) => r.a));
  if (!taken.has(base)) return base;
  for (let i = 2; ; i++) if (!taken.has(`${base}${i}`)) return `${base}${i}`;
}

function log(db: Db | Tx, event_type: WorkflowEventType, actor_id: string, person_id: string, previous_state: string | null, new_state: string | null, metadata: Record<string, unknown> = {}) {
  recordEvent(db, { correlation_id: `account-${crypto.randomUUID()}`, rfp_id: null, actor_type: "user", actor_id, event_type, previous_state, new_state, related_object_type: "person", related_object_id: person_id, metadata });
}

export interface AccountRow {
  personId: string;
  role: Role;
  state: "invited" | "active" | "expired" | "off";
  lastSignIn: string | null;
}

/** Every account by person, for People. */
export function accountsByPerson(db: Db, now: Date = new Date()): Map<string, AccountRow> {
  const rows = db.select().from(accounts).all();
  return new Map(
    rows.map((a) => [
      a.person_id,
      {
        personId: a.person_id,
        role: a.role,
        state: a.turned_off_at ? "off" : a.password_hash ? "active" : a.invite_expires_at && a.invite_expires_at > now.toISOString() ? "invited" : "expired",
        lastSignIn: a.last_sign_in_at,
      },
    ]),
  );
}

export interface TeamAccount extends AccountRow {
  name: string;
  email: string | null;
}

/** Settings › Team: everyone with an account, the ones who can sign in first, then by name. */
export function teamAccounts(db: Db, now: Date = new Date()): TeamAccount[] {
  const byPerson = accountsByPerson(db, now);
  const order = { active: 0, invited: 1, expired: 2, off: 3 } as const;
  return db
    .select({ personId: people.person_id, name: people.name, email: people.email })
    .from(accounts)
    .innerJoin(people, eq(people.person_id, accounts.person_id))
    .all()
    .map((p) => ({ ...byPerson.get(p.personId)!, name: p.name, email: p.email }))
    .sort((a, b) => order[a.state] - order[b.state] || a.name.localeCompare(b.name));
}

export const superAdminCount = (db: Db) =>
  db
    .select({ n: sql<number>`count(*)` })
    .from(accounts)
    .where(and(eq(accounts.role, "super_admin"), isNull(accounts.turned_off_at), sql`${accounts.password_hash} IS NOT NULL`))
    .get()?.n ?? 0;

/**
 * A one-time link for a person to set their password, with the role they'll have. Inviting
 * again replaces the old link (and is how a forgotten password is reset); their sessions end.
 */
export function invite(db: Db, input: { person_id: string; role: Role; actor_id: string; email?: string | null }, now: Date = new Date()): (AccountResult & { token?: string }) {
  let p = db.select().from(people).where(eq(people.person_id, input.person_id)).get();
  if (!p) return { ok: false, message: "That person isn't on the list." };
  if (!ACCOUNT_ROLE.includes(input.role)) return { ok: false, message: "Pick a role." };
  // Someone on the SME list without an email gets one here, in the same step.
  const given = input.email?.trim();
  if (!p.email && given) {
    if (!EMAIL.test(given)) return { ok: false, message: "That email doesn't look right." };
    if (emailOwner(db, given)) return { ok: false, message: `Someone else signs in with ${given}.` };
    p = db.update(people).set({ email: given }).where(eq(people.person_id, p.person_id)).returning().get();
    recordEvent(db, { correlation_id: `account-${crypto.randomUUID()}`, rfp_id: null, actor_type: "user", actor_id: input.actor_id, event_type: "person.updated", previous_state: p.name, new_state: p.name, related_object_type: "person", related_object_id: p.person_id, metadata: { before: { email: null }, after: { email: given } } });
  }
  if (!p.email) return { ok: false, message: `Add ${p.name}'s email first. It's what they sign in with.` };
  const clash = emailOwner(db, p.email);
  if (clash && clash !== p.person_id) return { ok: false, message: `Someone else signs in with ${p.email}.` };
  const t = token();
  const existing = db.select().from(accounts).where(eq(accounts.person_id, p.person_id)).get();
  const values = { role: input.role, invite_hash: digest(t), invite_expires_at: days(INVITE_DAYS, now), invited_by: input.actor_id, turned_off_at: null, password_hash: null, password_set_at: null };
  if (existing) db.update(accounts).set(values).where(eq(accounts.person_id, p.person_id)).run();
  else db.insert(accounts).values({ person_id: p.person_id, actor_id: actorIdFor(db, p.name), ...values }).run();
  endSessions(db, p.person_id, now);
  log(db, "account.invited", input.actor_id, p.person_id, existing?.role ?? null, input.role, { name: p.name, reset: Boolean(existing?.password_hash) });
  return { ok: true, message: `Copy the link and send it to ${p.name}. It works once, for ${INVITE_DAYS} days.`, token: t };
}

/** The person an invite link is for, while it still works. */
export function inviteFor(db: Db, t: string, now: Date = new Date()): { personId: string; name: string; email: string | null; role: Role } | null {
  if (!t) return null;
  const row = db
    .select({ personId: accounts.person_id, name: people.name, email: people.email, role: accounts.role })
    .from(accounts)
    .innerJoin(people, eq(people.person_id, accounts.person_id))
    .where(and(eq(accounts.invite_hash, digest(t)), gt(accounts.invite_expires_at, now.toISOString()), isNull(accounts.turned_off_at)))
    .get();
  return row ?? null;
}

/** Sets the password from an invite link and signs them in. */
export function acceptInvite(db: Db, input: { token: string; password: string }, now: Date = new Date()): (AccountResult & { session?: string }) {
  const who = inviteFor(db, input.token, now);
  if (!who) return { ok: false, message: "This link has expired or was already used. Ask a super admin for a new one." };
  const problem = passwordProblem(input.password);
  if (problem) return { ok: false, message: problem };
  db.update(accounts)
    .set({ password_hash: hashPassword(input.password), password_set_at: now.toISOString(), invite_hash: null, invite_expires_at: null })
    .where(eq(accounts.person_id, who.personId))
    .run();
  const actor = db.select({ a: accounts.actor_id }).from(accounts).where(eq(accounts.person_id, who.personId)).get()!.a;
  log(db, "account.activated", actor, who.personId, "invited", "active");
  return { ok: true, message: `Welcome, ${who.name.split(" ")[0]}.`, session: startSession(db, who.personId, now) };
}

function emailOwner(db: Db, email: string): string | null {
  const row = db
    .select({ id: accounts.person_id })
    .from(accounts)
    .innerJoin(people, eq(people.person_id, accounts.person_id))
    .where(sql`lower(${people.email}) = ${email.trim().toLowerCase()}`)
    .get();
  return row?.id ?? null;
}

/**
 * G-05. A sign-in, right or wrong, goes on the record with the address it came from. A refused one
 * names the account only when the email belongs to one: whatever else was typed (a mistyped
 * address, or a password in the wrong box) is never stored, and neither is any password.
 */
export function signIn(db: Db, input: { email: string; password: string; address?: string }, now: Date = new Date()): (AccountResult & { session?: string }) {
  const id = input.email.trim() ? emailOwner(db, input.email) : null;
  const a = id ? db.select().from(accounts).where(eq(accounts.person_id, id)).get() : undefined;
  const address = input.address ?? null;
  if (!passwordOk(input.password, a?.turned_off_at ? null : (a?.password_hash ?? null)) || !a) {
    signInRefused(db, a ?? null, address, now);
    return { ok: false, message: "That email and password don't match." };
  }
  log(db, "account.signed_in", a.actor_id, a.person_id, null, null, { address });
  return { ok: true, message: "Signed in.", session: startSession(db, a.person_id, now) };
}

/**
 * The most refused sign-ins written in any ten minutes, all told and per account. The address
 * lockout (request-guard) stops one address early; these stop many addresses from filling the
 * record. Past either, a refusal is still refused, just not written again until the window moves.
 */
export const SIGN_IN_FAILED_CAP = { window_ms: 10 * 60_000, total: 100, per_account: 10 } as const;

function signInRefused(db: Db, a: { actor_id: string; person_id: string; turned_off_at: string | null } | null, address: string | null, now: Date) {
  const since = new Date(now.getTime() - SIGN_IN_FAILED_CAP.window_ms).toISOString();
  const recent = and(eq(workflow_events.event_type, "account.sign_in_failed"), gt(workflow_events.event_at, since));
  const total = db.select({ n: count() }).from(workflow_events).where(recent).get()?.n ?? 0;
  if (total >= SIGN_IN_FAILED_CAP.total) return;
  if (a) {
    const mine = db.select({ n: count() }).from(workflow_events).where(and(recent, eq(workflow_events.related_object_id, a.person_id))).get()?.n ?? 0;
    if (mine >= SIGN_IN_FAILED_CAP.per_account) return;
  }
  recordEvent(db, {
    correlation_id: `account-${crypto.randomUUID()}`,
    rfp_id: null,
    event_type: "account.sign_in_failed",
    // An email nobody owns names no person: the refusal is the sign-in check's own record.
    actor_type: a ? "user" : "system",
    actor_id: a?.actor_id ?? "auth.signIn",
    event_at: now.toISOString(),
    related_object_type: a ? "person" : null,
    related_object_id: a?.person_id ?? null,
    metadata: { address, known_account: Boolean(a), ...(a?.turned_off_at ? { turned_off: true } : {}) },
  });
}

function startSession(db: Db, person_id: string, now: Date): string {
  const t = token();
  const at = now.toISOString();
  db.insert(sessions).values({ session_hash: digest(t), person_id, created_at: at, expires_at: days(SESSION_DAYS, now), last_seen_at: at }).run();
  db.update(accounts).set({ last_sign_in_at: at }).where(eq(accounts.person_id, person_id)).run();
  return t;
}

/** Who a session cookie belongs to, or null. A session in use stays alive for SESSION_DAYS. */
export function sessionPerson(db: Db, t: string | undefined, now: Date = new Date()): Me | null {
  if (!t) return null;
  const at = now.toISOString();
  const row = db
    .select({ personId: accounts.person_id, actorId: accounts.actor_id, role: accounts.role, name: people.name, email: people.email, seen: sessions.last_seen_at })
    .from(sessions)
    .innerJoin(accounts, eq(accounts.person_id, sessions.person_id))
    .innerJoin(people, eq(people.person_id, accounts.person_id))
    .where(and(eq(sessions.session_hash, digest(t)), isNull(sessions.revoked_at), gt(sessions.expires_at, at), isNull(accounts.turned_off_at)))
    .get();
  if (!row) return null;
  // At most one write an hour per session.
  if (now.getTime() - Date.parse(row.seen) > 3_600_000) {
    db.update(sessions).set({ last_seen_at: at, expires_at: days(SESSION_DAYS, now) }).where(eq(sessions.session_hash, digest(t))).run();
  }
  return { personId: row.personId, actorId: row.actorId, role: row.role, name: row.name, email: row.email };
}

export function signOut(db: Db, t: string | undefined, now: Date = new Date()) {
  if (t) db.update(sessions).set({ revoked_at: now.toISOString() }).where(eq(sessions.session_hash, digest(t))).run();
}

function endSessions(db: Db | Tx, person_id: string, now: Date) {
  db.update(sessions)
    .set({ revoked_at: now.toISOString() })
    .where(and(eq(sessions.person_id, person_id), isNull(sessions.revoked_at)))
    .run();
}

/** Never leaves the workspace without a super admin who can sign in. */
export function lastSuperAdmin(db: Db, person_id: string): boolean {
  const a = db.select().from(accounts).where(eq(accounts.person_id, person_id)).get();
  return a?.role === "super_admin" && !a.turned_off_at && Boolean(a.password_hash) && superAdminCount(db) <= 1;
}

export function setRole(db: Db, input: { person_id: string; role: Role; actor_id: string }): AccountResult {
  const a = db.select().from(accounts).where(eq(accounts.person_id, input.person_id)).get();
  if (!a) return { ok: false, message: "They can't sign in yet. Invite them first." };
  if (!ACCOUNT_ROLE.includes(input.role)) return { ok: false, message: "Pick a role." };
  if (a.role === input.role) return { ok: true, message: "Nothing changed." };
  if (lastSuperAdmin(db, input.person_id)) return { ok: false, message: "Someone else has to be a super admin first." };
  // G-04: one transaction, so a crash can't leave a viewer with a live key.
  const name = db.transaction((tx) => {
    tx.update(accounts).set({ role: input.role }).where(eq(accounts.person_id, input.person_id)).run();
    const name = nameOf(tx, input.person_id);
    log(tx, "account.role_changed", input.actor_id, input.person_id, a.role, input.role, { name });
    // A viewer changes nothing, so neither does an agent acting for one.
    if (input.role === "viewer") revokeKeysFor(tx, a.actor_id, input.actor_id, "made a viewer");
    return name;
  });
  return { ok: true, message: `${name} is now ${ROLE_LABEL[input.role] === "Viewer" ? "a viewer" : `a ${ROLE_LABEL[input.role].toLowerCase()}`}.` };
}

/** They can't sign in any more, and every browser they're signed in on is signed out. */
export function turnOff(db: Db, input: { person_id: string; actor_id: string }, now: Date = new Date()): AccountResult {
  const a = db.select().from(accounts).where(eq(accounts.person_id, input.person_id)).get();
  if (!a || a.turned_off_at) return { ok: true, message: "They already can't sign in." };
  if (lastSuperAdmin(db, input.person_id)) return { ok: false, message: "Someone else has to be a super admin first." };
  // G-04: one transaction, so a crash can't leave a turned-off person with a session or a live key.
  const name = db.transaction((tx) => {
    tx.update(accounts).set({ turned_off_at: now.toISOString(), invite_hash: null, invite_expires_at: null }).where(eq(accounts.person_id, input.person_id)).run();
    endSessions(tx, input.person_id, now);
    revokeKeysFor(tx, a.actor_id, input.actor_id, "turned off", now);
    const name = nameOf(tx, input.person_id);
    log(tx, "account.turned_off", input.actor_id, input.person_id, a.role, null, { name });
    return name;
  });
  return { ok: true, message: `${name} can't sign in any more.` };
}

export function signOutEverywhere(db: Db, input: { person_id: string; actor_id: string }, now: Date = new Date()): AccountResult {
  endSessions(db, input.person_id, now);
  const name = nameOf(db, input.person_id);
  log(db, "account.signed_out_everywhere", input.actor_id, input.person_id, null, null, { name });
  return { ok: true, message: `${name} is signed out everywhere.` };
}

const nameOf = (db: Db | Tx, person_id: string) => db.select({ n: people.name }).from(people).where(eq(people.person_id, person_id)).get()?.n ?? "They";

/**
 * The first super admin, when sign-in is switched on and nobody can sign in yet. Whoever holds
 * the workspace's admin password (or the site password, when there is none) names themselves.
 * An existing person with that email is used, so Nikki keeps her history.
 */
export function firstSuperAdmin(db: Db, input: { name: string; email: string; password: string }, now: Date = new Date()): (AccountResult & { session?: string }) {
  if (superAdminCount(db) > 0) return { ok: false, message: "Sign-in is already set up. Sign in instead." };
  const name = input.name.trim().replace(/\s+/g, " ");
  const email = input.email.trim();
  if (!name) return { ok: false, message: "Give your name." };
  if (!EMAIL.test(email)) return { ok: false, message: "That email doesn't look right." };
  const problem = passwordProblem(input.password);
  if (problem) return { ok: false, message: problem };
  const known = db.select().from(people).where(sql`lower(${people.email}) = ${email.toLowerCase()}`).get() ?? db.select().from(people).where(eq(people.name, name)).get();
  const person = known ?? db.insert(people).values({ name, email }).returning().get();
  if (!person.email) db.update(people).set({ email }).where(eq(people.person_id, person.person_id)).run();
  const existing = db.select().from(accounts).where(eq(accounts.person_id, person.person_id)).get();
  const values = { role: "super_admin" as const, password_hash: hashPassword(input.password), password_set_at: now.toISOString(), invite_hash: null, invite_expires_at: null, turned_off_at: null };
  if (existing) db.update(accounts).set(values).where(eq(accounts.person_id, person.person_id)).run();
  else db.insert(accounts).values({ person_id: person.person_id, actor_id: actorIdFor(db, person.name), invited_by: null, ...values }).run();
  const actor = db.select({ a: accounts.actor_id }).from(accounts).where(eq(accounts.person_id, person.person_id)).get()!.a;
  log(db, "account.activated", actor, person.person_id, null, "super_admin", { name: person.name, first: true });
  return { ok: true, message: `Welcome, ${person.name.split(" ")[0]}.`, session: startSession(db, person.person_id, now) };
}
