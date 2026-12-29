import { createHash, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { startsWithModule } from "@/lib/domain/actor-kind";
import { and, count, eq, gt, isNull, sql } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { txDb, type Tx } from "@/lib/domain/tx";
import type { WorkflowEventType } from "@/lib/domain/enums";
import { ACCOUNT_ROLE } from "@/lib/domain/enums";
import { accounts, people, sessions, workflow_events } from "@/lib/domain/schema";
import { recordEvent } from "@/lib/domain/events";
import { revokeKeysFor } from "@/lib/agent/keys";
import { WindowCounter } from "@/lib/shell/request-guard";
import { INVITE_DAYS } from "./invite";
import { DAY_MS } from "@/lib/time/day";
import { emailKey } from "@/lib/people/email";
import { emailIs } from "@/lib/people/email-sql";

/**
 * D-089. Per-person sign-in. A super admin invites someone from People; the one-time link lets
 * them set a password; signing in makes a session the cookie names. Nothing is emailed (rules.ts
 * rule 8): the admin copies the link, as with review links. Entra later only replaces how a
 * person proves it's them; accounts, roles and sessions stay.
 */
export type Role = (typeof ACCOUNT_ROLE)[number];

export const ROLE_LABEL: Record<Role, string> = { super_admin: "Super admin", writer: "Writer", viewer: "Viewer" };
export const ROLE_HINT: Record<Role, string> = {
  super_admin: "Everything, plus people, roles and policy",
  writer: "Edits RFPs, the Library and facts",
  viewer: "Sees everything, changes nothing",
};

/** A session ends after this many days unused, */
const SESSION_IDLE_DAYS = 7;
/** and after this many days whatever happens; the cookie lasts as long. */
export const SESSION_MAX_DAYS = 30;
const MIN_PASSWORD = 12;
/** Wrong passwords for one account in the window that lock it, and for how long. */
export const ACCOUNT_LOCK = { tries: 10, window_ms: 15 * 60_000, lock_ms: 15 * 60_000, known_address_days: 30 } as const;
export const LOCKED = "Too many wrong passwords for this account. Wait 15 minutes, or ask a super admin for a new sign-in link.";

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
const days = (n: number, from: Date) => new Date(from.getTime() + n * DAY_MS).toISOString();

/** Clears a lock and its count: on a sign-in, a new link, or a changed password. */
const UNLOCKED = { failed_count: 0, failed_since: null, locked_until: null } as const;

/** Wrong passwords for emails nobody owns, counted by the email's digest so none is stored. */
const unknownEmails = new WindowCounter(ACCOUNT_LOCK.tries, ACCOUNT_LOCK.window_ms, 10_000, "unknown_sign_ins");
const unknownKey = (email: string) => digest(emailKey(email));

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

/**
 * Passwords the length rule lets through but anyone would try first, lower-cased. With
 * these, a password made of the person's own name or email, or of the app's name, is refused.
 */
const BANNED = new Set([
  "password1234", "password12345", "password123456", "passwordpassword", "123456789012", "1234567890123",
  "qwertyuiop12", "qwertyuiop123", "qwertyuiopasdf", "iloveyou1234", "welcome12345", "welcome123456",
  "letmein12345", "changeme1234", "administrator", "administrator1", "abcdefghijkl", "abc123abc123",
  "trustno11234", "football1234", "baseball1234", "sunshine1234", "princess1234", "superman1234",
]);
const APP_WORDS = ["tsirfx", "tsi rfx", "rfxplatform", "transworld"];

export function passwordProblem(password: string, who: { email?: string | null; name?: string | null } = {}): string | null {
  if (password.length < MIN_PASSWORD) return `Use at least ${MIN_PASSWORD} characters.`;
  if (password.length > 200) return "That password is too long.";
  const lower = password.normalize("NFC").toLowerCase();
  if (BANNED.has(lower) || /^(.)\1+$/.test(lower)) return "That password is one people guess first. Pick another.";
  const squashed = lower.replace(/[^a-z0-9]/g, "");
  const own = [who.email?.split("@")[0], ...(who.name ?? "").split(/\s+/), ...APP_WORDS]
    .map((w) => (w ?? "").toLowerCase().replace(/[^a-z0-9]/g, ""))
    .filter((w) => w.length >= 4);
  // Mostly a name or email with a few characters added is still a guess.
  if (own.some((w) => squashed.includes(w) && squashed.length - w.length < 6)) return "That password is too close to your name, your email or the app's. Pick another.";
  return null;
}

/** `first.last`, the actor id convention (CONVENTIONS.actorIds). Accents fold; a clash takes a number. */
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
  const dotted = parts.length > 1 ? `${parts[0]}.${parts[parts.length - 1]}` : `${parts[0] ?? "person"}.tsi`;
  // D-447: a sign-in id never looks like Signet's own (`chain.ocr`) or an agent's (`agent.smith`).
  const base = startsWithModule(dotted) ? dotted.replace(".", "-") : dotted;
  const taken = new Set(db.select({ a: accounts.actor_id }).from(accounts).all().map((r) => r.a));
  if (!taken.has(base)) return base;
  for (let i = 2; ; i++) if (!taken.has(`${base}${i}`)) return `${base}${i}`;
}

function log(db: Db | Tx, event_type: WorkflowEventType, actor_id: string, person_id: string, previous_state: string | null, new_state: string | null, metadata: Record<string, unknown> = {}, at?: Date) {
  recordEvent(db, { correlation_id: `account-${crypto.randomUUID()}`, rfp_id: null, actor_type: "user", actor_id, event_type, previous_state, new_state, related_object_type: "person", related_object_id: person_id, metadata, ...(at ? { event_at: at.toISOString() } : {}) });
}

export interface AccountRow {
  personId: string;
  role: Role;
  state: "invited" | "active" | "expired" | "off";
  lastSignIn: string | null;
}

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

/** Settings › Workspace: everyone with an account, the ones who can sign in first, then by name. */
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
  if (!p) return { ok: false, message: "That person is not on the list." };
  if (!ACCOUNT_ROLE.includes(input.role)) return { ok: false, message: "Choose a role." };
  // A new link clears the password, so the last super admin would leave the site with none, and the
  // sign-in page would offer "set up the first super admin" to anyone holding the setup password. Only a
  // super admin can invite, so the person refused here is that super admin, who can change the password instead.
  if (lastSuperAdmin(db, p.person_id)) return { ok: false, message: "You are the only super admin, and a new link would remove your password. To change your password, use Change password on Settings. To send a link, make someone else a super admin first." };
  // Someone on the SME list without an email gets one here, in the same step.
  const given = input.email?.trim();
  if (!p.email && given) {
    if (!EMAIL.test(given)) return { ok: false, message: "That email does not look right." };
    if (emailOwners(db, given).length) return { ok: false, message: `Someone else signs in with ${given}.` };
    p = db.update(people).set({ email: given }).where(eq(people.person_id, p.person_id)).returning().get();
    recordEvent(db, { correlation_id: `account-${crypto.randomUUID()}`, rfp_id: null, actor_type: "user", actor_id: input.actor_id, event_type: "person.updated", previous_state: p.name, new_state: p.name, related_object_type: "person", related_object_id: p.person_id, metadata: { before: { email: null }, after: { email: given } } });
  }
  if (!p.email) return { ok: false, message: `Add ${p.name}'s email first. It is what they sign in with.` };
  if (emailOwners(db, p.email).some((id) => id !== p.person_id)) return { ok: false, message: `Someone else signs in with ${p.email}.` };
  const t = token();
  const existing = db.select().from(accounts).where(eq(accounts.person_id, p.person_id)).get();
  const values = { role: input.role, invite_hash: digest(t), invite_expires_at: days(INVITE_DAYS, now), invited_by: input.actor_id, turned_off_at: null, password_hash: null, password_set_at: null, ...UNLOCKED };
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

export function acceptInvite(db: Db, input: { token: string; password: string }, now: Date = new Date()): (AccountResult & { session?: string }) {
  const who = inviteFor(db, input.token, now);
  if (!who) return { ok: false, message: "This link has expired or was already used. Ask a super admin for a new one." };
  const problem = passwordProblem(input.password, who);
  if (problem) return { ok: false, message: problem };
  db.update(accounts)
    .set({ password_hash: hashPassword(input.password), password_set_at: now.toISOString(), invite_hash: null, invite_expires_at: null, ...UNLOCKED })
    .where(eq(accounts.person_id, who.personId))
    .run();
  const actor = db.select({ a: accounts.actor_id }).from(accounts).where(eq(accounts.person_id, who.personId)).get()!.a;
  log(db, "account.activated", actor, who.personId, "invited", "active");
  return { ok: true, message: `Welcome, ${who.name.split(" ")[0]}.`, session: startSession(db, who.personId, now) };
}

/** The people who sign in with this address, case and spaces aside: one, or two only if both were set up before addresses were compared this way. */
function emailOwners(db: Db, email: string): string[] {
  return db
    .select({ id: accounts.person_id })
    .from(accounts)
    .innerJoin(people, eq(people.person_id, accounts.person_id))
    .where(emailIs(people.email, email))
    .orderBy(accounts.person_id)
    .all()
    .map((r) => r.id);
}

/**
 * A sign-in, right or wrong, goes on the record with the address it came from. A refused one
 * names the account only when the email belongs to one: whatever else was typed (a mistyped
 * address, or a password in the wrong box) is never stored, and neither is any password.
 */
export function signIn(db: Db, input: { email: string; password: string; address?: string }, now: Date = new Date()): (AccountResult & { session?: string }) {
  const email = input.email.trim();
  const owned = (email ? emailOwners(db, email) : []).map((id) => db.select().from(accounts).where(eq(accounts.person_id, id)).get()!);
  const address = input.address ?? null;
  // The password is always checked, so a locked, unknown or turned-off email takes as long as any other.
  // Two sign-ins under one address each keep their own password: the one it fits signs in, so neither is shut out.
  const fits = owned.find((o) => passwordOk(input.password, o.turned_off_at ? null : o.password_hash));
  if (!owned.length) passwordOk(input.password, null);
  const a = fits ?? owned[0];
  const right = Boolean(fits);
  // Ten wrong passwords for one email in 15 minutes lock it for 15 minutes, the right password
  // included, except from an address the person signed in from lately, so guessing from elsewhere
  // can't keep them out. An email nobody owns locks the same way, so the lock says nothing about who has an account.
  if (a ? lockedUntil(a, now) && !(right && knownAddress(db, a.person_id, address, now)) : unknownEmails.blocked(unknownKey(email), now.getTime())) {
    if (a && !right) triedWhileLocked(db, a);
    signInRefused(db, a ?? null, address, now);
    return { ok: false, message: LOCKED };
  }
  if (!right || !a) {
    // Every account at the address counts the miss, so a twin can't be guessed at past the other's lock.
    if (owned.length) for (const o of owned) wrongPassword(db, o, now);
    else if (email) unknownEmails.hit(unknownKey(email), now.getTime());
    signInRefused(db, a ?? null, address, now);
    return { ok: false, message: "That email and password do not match." };
  }
  if (a.failed_count || a.locked_until) db.update(accounts).set(UNLOCKED).where(eq(accounts.person_id, a.person_id)).run();
  log(db, "account.signed_in", a.actor_id, a.person_id, null, null, { address }, now);
  return { ok: true, message: "Signed in.", session: startSession(db, a.person_id, now) };
}

function lockedUntil(a: { locked_until: string | null }, now: Date): boolean {
  return Boolean(a.locked_until && a.locked_until > now.toISOString());
}

/** Whether this person signed in from this address in the last 30 days. No address, or one the proxy didn't name ("local"), is never known. */
function knownAddress(db: Db, person_id: string, address: string | null, now: Date): boolean {
  if (!address || address === "local") return false;
  const since = new Date(now.getTime() - ACCOUNT_LOCK.known_address_days * DAY_MS).toISOString();
  return Boolean(
    db
      .select({ id: workflow_events.event_id })
      .from(workflow_events)
      .where(
        and(
          eq(workflow_events.event_type, "account.signed_in"),
          eq(workflow_events.related_object_id, person_id),
          gt(workflow_events.event_at, since),
          sql`json_extract(${workflow_events.metadata}, '$.address') = ${address}`,
        ),
      )
      .limit(1)
      .get(),
  );
}

/** Counts one wrong password on the account's row, so a deploy doesn't reset it; the tenth in a window locks it for `lock_ms`. */
function wrongPassword(db: Db, a: typeof accounts.$inferSelect, now: Date) {
  const fresh = !a.failed_since || Date.parse(a.failed_since) + ACCOUNT_LOCK.window_ms <= now.getTime();
  const since = fresh ? now.toISOString() : a.failed_since!;
  const n = fresh ? 1 : a.failed_count + 1;
  const locks = n >= ACCOUNT_LOCK.tries;
  const until = new Date(now.getTime() + ACCOUNT_LOCK.lock_ms).toISOString();
  db.update(accounts)
    .set({ failed_count: n, failed_since: since, locked_until: locks ? until : null })
    .where(eq(accounts.person_id, a.person_id))
    .run();
  if (locks && !a.locked_until) {
    recordEvent(db, {
      correlation_id: `account-${crypto.randomUUID()}`,
      rfp_id: null,
      event_type: "account.locked",
      actor_type: "system",
      actor_id: "auth.signIn",
      event_at: now.toISOString(),
      related_object_type: "person",
      related_object_id: a.person_id,
      new_state: until,
      metadata: { name: nameOf(db, a.person_id), tries: n },
    });
  }
}

/**
 * G-07a L2. A wrong password while locked still counts on the row, so the super admin's Today can
 * say how many came in. It doesn't move the lock or its window: guessing can't stretch it.
 */
function triedWhileLocked(db: Db, a: typeof accounts.$inferSelect) {
  db.update(accounts).set({ failed_count: sql`${accounts.failed_count} + 1` }).where(eq(accounts.person_id, a.person_id)).run();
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
  db.insert(sessions).values({ session_hash: digest(t), person_id, created_at: at, expires_at: sessionEnd(at, now), last_seen_at: at }).run();
  db.update(accounts).set({ last_sign_in_at: at }).where(eq(accounts.person_id, person_id)).run();
  return t;
}

/** When a session ends if it goes unused from `now`: a week on, but never past its 30th day. */
function sessionEnd(created_at: string, now: Date): string {
  const idle = days(SESSION_IDLE_DAYS, now);
  const cap = days(SESSION_MAX_DAYS, new Date(created_at));
  return idle < cap ? idle : cap;
}

/** Who a session cookie belongs to, or null. A session in use stays alive for a week at a time, for 30 days at most. */
export function sessionPerson(db: Db, t: string | undefined, now: Date = new Date()): Me | null {
  if (!t) return null;
  const at = now.toISOString();
  const row = db
    .select({ personId: accounts.person_id, actorId: accounts.actor_id, role: accounts.role, name: people.name, email: people.email, seen: sessions.last_seen_at, created: sessions.created_at })
    .from(sessions)
    .innerJoin(accounts, eq(accounts.person_id, sessions.person_id))
    .innerJoin(people, eq(people.person_id, accounts.person_id))
    .where(
      and(
        eq(sessions.session_hash, digest(t)),
        isNull(sessions.revoked_at),
        gt(sessions.expires_at, at),
        // Sessions made before G-07a slid 14 days at a time with no end; the 30-day cap holds them too.
        gt(sessions.created_at, new Date(now.getTime() - SESSION_MAX_DAYS * DAY_MS).toISOString()),
        isNull(accounts.turned_off_at),
      ),
    )
    .get();
  if (!row) return null;
  // At most one write an hour per session.
  if (now.getTime() - Date.parse(row.seen) > 3_600_000) {
    db.update(sessions).set({ last_seen_at: at, expires_at: sessionEnd(row.created, now) }).where(eq(sessions.session_hash, digest(t))).run();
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
  if (!a) return { ok: false, message: "They cannot sign in yet. Invite them first." };
  if (!ACCOUNT_ROLE.includes(input.role)) return { ok: false, message: "Choose a role." };
  if (a.role === input.role) return { ok: true, message: "Nothing changed." };
  if (lastSuperAdmin(db, input.person_id)) return { ok: false, message: "Someone else has to be a super admin first." };
  // One transaction, so a crash can't leave a viewer with a live key.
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
  if (!a || a.turned_off_at) return { ok: true, message: "They already cannot sign in." };
  if (lastSuperAdmin(db, input.person_id)) return { ok: false, message: "Someone else has to be a super admin first." };
  // One transaction, so a crash can't leave a turned-off person with a session or a live key.
  const name = db.transaction((tx) => {
    tx.update(accounts).set({ turned_off_at: now.toISOString(), invite_hash: null, invite_expires_at: null }).where(eq(accounts.person_id, input.person_id)).run();
    endSessions(tx, input.person_id, now);
    revokeKeysFor(tx, a.actor_id, input.actor_id, "turned off", now);
    const name = nameOf(tx, input.person_id);
    log(tx, "account.turned_off", input.actor_id, input.person_id, a.role, null, { name });
    return name;
  });
  return { ok: true, message: `${name} cannot sign in any more.` };
}

export function signOutEverywhere(db: Db, input: { person_id: string; actor_id: string }, now: Date = new Date()): AccountResult {
  endSessions(db, input.person_id, now);
  const name = nameOf(db, input.person_id);
  log(db, "account.signed_out_everywhere", input.actor_id, input.person_id, null, null, { name });
  return { ok: true, message: `${name} is signed out everywhere.` };
}

/** Accounts locked right now, for the super admin's Today, with the wrong passwords counted since the window opened. */
export function lockedAccounts(db: Db, now: Date = new Date()): { personId: string; name: string; until: string; tries: number }[] {
  return db
    .select({ personId: accounts.person_id, name: people.name, until: accounts.locked_until, tries: accounts.failed_count })
    .from(accounts)
    .innerJoin(people, eq(people.person_id, accounts.person_id))
    .where(and(gt(accounts.locked_until, now.toISOString()), isNull(accounts.turned_off_at)))
    .all()
    .map((r) => ({ ...r, until: r.until! }));
}

/**
 * A super admin lifts a lock before it runs out, once they know it was the person. The
 * count starts again; their password and sessions are untouched.
 */
export function unlockAccount(db: Db, input: { person_id: string; actor_id: string }, now: Date = new Date()): AccountResult {
  const a = db.select().from(accounts).where(eq(accounts.person_id, input.person_id)).get();
  const name = nameOf(db, input.person_id);
  if (!a || !lockedUntil(a, now)) return { ok: false, message: `${name}'s sign-in is not locked.` };
  db.update(accounts).set(UNLOCKED).where(eq(accounts.person_id, a.person_id)).run();
  log(db, "account.unlocked", input.actor_id, a.person_id, a.locked_until, null, { name, tries: a.failed_count }, now);
  return { ok: true, message: `${name} can sign in again.` };
}

/**
 * A person changes their own password: the current one first, then the new one under the
 * same rules as an invite. Every session they have ends, and the one they're using starts afresh.
 */
export function changePassword(db: Db, input: { person_id: string; current: string; next: string }, now: Date = new Date()): (AccountResult & { session?: string }) {
  const a = db.select().from(accounts).where(eq(accounts.person_id, input.person_id)).get();
  if (!a || a.turned_off_at || !passwordOk(input.current, a.password_hash)) return { ok: false, message: "Your current password is not right." };
  const p = db.select({ name: people.name, email: people.email }).from(people).where(eq(people.person_id, input.person_id)).get();
  const problem = passwordProblem(input.next, p ?? {});
  if (problem) return { ok: false, message: problem };
  if (passwordOk(input.next, a.password_hash)) return { ok: false, message: "That is your current password. Choose a new one." };
  const session = db.transaction((tx) => {
    tx.update(accounts).set({ password_hash: hashPassword(input.next), password_set_at: now.toISOString(), ...UNLOCKED }).where(eq(accounts.person_id, a.person_id)).run();
    endSessions(tx, a.person_id, now);
    log(tx, "account.password_changed", a.actor_id, a.person_id, null, null, { name: p?.name ?? null });
    return startSession(txDb(tx), a.person_id, now);
  });
  return { ok: true, message: "Password changed. You are still signed in here; everywhere else signs in again. Agent keys acting for you keep working.", session };
}

const nameOf = (db: Db | Tx, person_id: string) => db.select({ n: people.name }).from(people).where(eq(people.person_id, person_id)).get()?.n ?? "They";

/**
 * The first super admin, when sign-in is switched on and nobody can sign in yet. Whoever holds
 * the workspace's admin password (or the site password, when there is none) names themselves.
 * An existing person with that email is used, so Nikki keeps her history.
 */
export function firstSuperAdmin(db: Db, input: { name: string; email: string; password: string; proof?: "admin" | "site" }, now: Date = new Date()): (AccountResult & { session?: string }) {
  if (superAdminCount(db) > 0) return { ok: false, message: "Sign-in is already set up. Sign in instead." };
  // Once anyone has signed up, a site with no super admin is a fault, not a new site: the site password
  // is shared with the team, so only the admin password, held by whoever runs the server, sets it up again.
  if (input.proof !== "admin" && db.select({ n: workflow_events.sequence }).from(workflow_events).where(eq(workflow_events.event_type, "account.activated")).limit(1).get())
    return { ok: false, message: "Sign-in was set up before, so only the admin password can set it up again." };
  const name = input.name.trim().replace(/\s+/g, " ");
  const email = input.email.trim();
  if (!name) return { ok: false, message: "Give your name." };
  if (!EMAIL.test(email)) return { ok: false, message: "That email does not look right." };
  const problem = passwordProblem(input.password, input);
  if (problem) return { ok: false, message: problem };
  const known = db.select().from(people).where(emailIs(people.email, email)).get() ?? db.select().from(people).where(eq(people.name, name)).get();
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
