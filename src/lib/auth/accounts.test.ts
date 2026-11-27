import { afterEach, describe, expect, it } from "vitest";
import { keepCountersIn } from "@/lib/shell/request-guard";
import { lockedTries, openActs } from "@/lib/today/acts";
import { eq } from "drizzle-orm";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { ACCOUNT_LOCK, LOCKED, changePassword, lockedAccounts, passwordProblem, acceptInvite, accountsByPerson, actorIdFor, firstSuperAdmin, invite, inviteFor, passwordOk, hashPassword, safeNext, sessionPerson, setRole, SIGN_IN_FAILED_CAP, signIn, signOut, signOutEverywhere, superAdminCount, teamAccounts, turnOff, unlockAccount } from "./accounts";
import { personId } from "@/lib/people/ids";

const NOW = new Date("2026-09-26T15:00:00Z");
const PASSWORD = "a long enough sentence";

function seed() {
  const db = openDb(":memory:");
  const nikki = db.insert(S.people).values({ name: "Nikki Parker", email: "nikki.parker@tsico.com" }).returning().get();
  const maya = db.insert(S.people).values({ name: "Maya Chen", email: "maya.chen@tsico.com" }).returning().get();
  const first = firstSuperAdmin(db, { name: "Nikki Parker", email: "Nikki.Parker@tsico.com", password: PASSWORD }, NOW);
  return { db, nikki, maya, first };
}

describe("passwords", () => {
  it("hashes with a salt and checks in constant time", () => {
    const h = hashPassword(PASSWORD);
    expect(h).not.toContain(PASSWORD);
    expect(hashPassword(PASSWORD)).not.toBe(h);
    expect(passwordOk(PASSWORD, h)).toBe(true);
    expect(passwordOk("something else entirely", h)).toBe(false);
    expect(passwordOk(PASSWORD, null)).toBe(false);
  });

  it("sends a person back only to a path on this site", () => {
    expect(safeNext("/rfps/1/plan")).toBe("/rfps/1/plan");
    for (const bad of ["https://evil.test", "//evil.test", "/\\evil.test", "/sign-in", null]) expect(safeNext(bad)).toBe("/today");
  });
});

describe("first super admin", () => {
  it("joins the existing person, so their history keeps its actor id", () => {
    const { db, nikki, first } = seed();
    expect(first.ok).toBe(true);
    const me = sessionPerson(db, first.session, NOW);
    expect(me).toMatchObject({ personId: nikki.person_id, actorId: "nikki.parker", role: "super_admin" });
    expect(superAdminCount(db)).toBe(1);
    expect(firstSuperAdmin(db, { name: "Someone", email: "x@tsico.com", password: PASSWORD }, NOW).ok).toBe(false);
  });
});

describe("invites", () => {
  it("makes a one-time link that sets a password and signs in", () => {
    const { db, maya } = seed();
    const r = invite(db, { person_id: maya.person_id, role: "writer", actor_id: "nikki.parker" }, NOW);
    expect(r.ok).toBe(true);
    expect(inviteFor(db, r.token!, NOW)?.name).toBe("Maya Chen");
    expect(accountsByPerson(db, NOW).get(maya.person_id)?.state).toBe("invited");
    expect(acceptInvite(db, { token: r.token!, password: "short" }, NOW).ok).toBe(false);
    const done = acceptInvite(db, { token: r.token!, password: PASSWORD }, NOW);
    expect(done.ok).toBe(true);
    expect(sessionPerson(db, done.session, NOW)).toMatchObject({ actorId: "maya.chen", role: "writer" });
    // Spent.
    expect(inviteFor(db, r.token!, NOW)).toBeNull();
    expect(signIn(db, { email: " MAYA.chen@tsico.com ", password: PASSWORD }, NOW).ok).toBe(true);
    expect(signIn(db, { email: "maya.chen@tsico.com", password: "wrong password here" }, NOW).ok).toBe(false);
  });

  it("runs out after seven days", () => {
    const { db, maya } = seed();
    const r = invite(db, { person_id: maya.person_id, role: "viewer", actor_id: "nikki.parker" }, NOW);
    const later = new Date(NOW.getTime() + 8 * 86_400_000);
    expect(inviteFor(db, r.token!, later)).toBeNull();
    expect(accountsByPerson(db, later).get(maya.person_id)?.state).toBe("expired");
  });

  it("needs an email nobody else signs in with", () => {
    const { db } = seed();
    const noEmail = db.insert(S.people).values({ name: "No Email" }).returning().get();
    expect(invite(db, { person_id: noEmail.person_id, role: "writer", actor_id: "nikki.parker" }, NOW).ok).toBe(false);
    const twin = db.insert(S.people).values({ name: "Nikki Twin", email: "nikki.parker@tsico.com" }).returning().get();
    expect(invite(db, { person_id: twin.person_id, role: "writer", actor_id: "nikki.parker" }, NOW).ok).toBe(false);
  });

  it("re-inviting resets the password and signs them out", () => {
    const { db, maya } = seed();
    const r = invite(db, { person_id: maya.person_id, role: "writer", actor_id: "nikki.parker" }, NOW);
    const s = acceptInvite(db, { token: r.token!, password: PASSWORD }, NOW).session;
    invite(db, { person_id: maya.person_id, role: "writer", actor_id: "nikki.parker" }, NOW);
    expect(sessionPerson(db, s, NOW)).toBeNull();
    expect(signIn(db, { email: "maya.chen@tsico.com", password: PASSWORD }, NOW).ok).toBe(false);
  });
});

describe("roles and turning off", () => {
  it("never leaves the workspace without a super admin", () => {
    const { db, nikki } = seed();
    expect(setRole(db, { person_id: nikki.person_id, role: "writer", actor_id: "nikki.parker" }).ok).toBe(false);
    expect(turnOff(db, { person_id: nikki.person_id, actor_id: "nikki.parker" }, NOW).ok).toBe(false);
  });

  it("a new link for the last super admin is refused, so nobody can claim the first super admin's place", () => {
    const { db, nikki, first } = seed();
    expect(invite(db, { person_id: nikki.person_id, role: "super_admin", actor_id: "nikki.parker" }, NOW)).toEqual({ ok: false, message: "You are the only super admin, and a new link would remove your password. To change your password, use Change password on Settings. To send a link, make someone else a super admin first." });
    expect(superAdminCount(db)).toBe(1);
    expect(sessionPerson(db, first.session, NOW)?.role).toBe("super_admin");
    expect(firstSuperAdmin(db, { name: "Mallory", email: "mallory@example.com", password: PASSWORD }, NOW).ok).toBe(false);
  });

  it("once sign-in was set up, a site left with no super admin is set up again only with the admin password", () => {
    const { db, nikki } = seed();
    db.update(S.accounts).set({ role: "writer" }).where(eq(S.accounts.person_id, nikki.person_id)).run();
    expect(superAdminCount(db)).toBe(0);
    expect(firstSuperAdmin(db, { name: "Mallory", email: "mallory@example.com", password: PASSWORD, proof: "site" }, NOW)).toEqual({ ok: false, message: "Sign-in was set up before, so only the admin password can set it up again." });
    expect(firstSuperAdmin(db, { name: "Nikki Parker", email: "Nikki.Parker@tsico.com", password: PASSWORD, proof: "admin" }, NOW).ok).toBe(true);
  });

  it("with a second super admin, a new link for either one works", () => {
    const { db, nikki, maya } = seed();
    const r = invite(db, { person_id: maya.person_id, role: "super_admin", actor_id: "nikki.parker" }, NOW);
    acceptInvite(db, { token: r.token!, password: PASSWORD }, NOW);
    expect(invite(db, { person_id: nikki.person_id, role: "super_admin", actor_id: "maya.chen" }, NOW).ok).toBe(true);
    expect(superAdminCount(db)).toBe(1);
  });

  it("turning off signs them out everywhere and keeps them out", () => {
    const { db, maya } = seed();
    const r = invite(db, { person_id: maya.person_id, role: "writer", actor_id: "nikki.parker" }, NOW);
    const s = acceptInvite(db, { token: r.token!, password: PASSWORD }, NOW).session;
    expect(setRole(db, { person_id: maya.person_id, role: "viewer", actor_id: "nikki.parker" }).ok).toBe(true);
    expect(sessionPerson(db, s, NOW)?.role).toBe("viewer");
    expect(turnOff(db, { person_id: maya.person_id, actor_id: "nikki.parker" }, NOW).ok).toBe(true);
    expect(sessionPerson(db, s, NOW)).toBeNull();
    expect(signIn(db, { email: "maya.chen@tsico.com", password: PASSWORD }, NOW).ok).toBe(false);
    const events = db.select().from(S.workflow_events).where(eq(S.workflow_events.related_object_id, maya.person_id)).all();
    expect(events.map((e) => e.event_type)).toEqual(["account.invited", "account.activated", "account.role_changed", "account.turned_off", "account.sign_in_failed"]);
  });

  it("signs out one browser, or every one", () => {
    const { db, nikki } = seed();
    const a = signIn(db, { email: "nikki.parker@tsico.com", password: PASSWORD }, NOW).session;
    const b = signIn(db, { email: "nikki.parker@tsico.com", password: PASSWORD }, NOW).session;
    signOut(db, a, NOW);
    expect(sessionPerson(db, a, NOW)).toBeNull();
    expect(sessionPerson(db, b, NOW)).not.toBeNull();
    signOutEverywhere(db, { person_id: nikki.person_id, actor_id: "nikki.parker" }, NOW);
    expect(sessionPerson(db, b, NOW)).toBeNull();
  });

  it("a session left unused for two weeks ends", () => {
    const { db, first } = seed();
    expect(sessionPerson(db, first.session, new Date(NOW.getTime() + 15 * 86_400_000))).toBeNull();
  });
});

describe("actorIdFor", () => {
  it("folds accents and takes a number on a clash", () => {
    const { db } = seed();
    expect(actorIdFor(db, "José Núñez")).toBe("jose.nunez");
    expect(actorIdFor(db, "Nikki Parker")).toBe("nikki.parker2");
    expect(actorIdFor(db, "Danielle (Dani) Smathers")).toBe("danielle.smathers");
  });
});

describe("Settings › Workspace list (D-166)", () => {
  it("lists every account with name and state, the ones who can sign in first", () => {
    const { db, maya } = seed();
    const zed = db.insert(S.people).values({ name: "Zed Adams", email: "zed@tsico.com" }).returning().get();
    invite(db, { person_id: maya.person_id, role: "viewer", actor_id: "nikki.parker" }, NOW);
    invite(db, { person_id: zed.person_id, role: "writer", actor_id: "nikki.parker" }, NOW);
    turnOff(db, { person_id: zed.person_id, actor_id: "nikki.parker" }, NOW);
    const rows = teamAccounts(db, NOW);
    expect(rows.map((r) => [r.name, r.state, r.role])).toEqual([
      ["Nikki Parker", "active", "super_admin"],
      ["Maya Chen", "invited", "viewer"],
      ["Zed Adams", "off", "writer"],
    ]);
    expect(rows[0]).toMatchObject({ email: "nikki.parker@tsico.com", lastSignIn: NOW.toISOString() });
    expect(rows[1].lastSignIn).toBeNull();
  });
});

describe("sign-ins on the record", () => {
  const of = (db: ReturnType<typeof seed>["db"], type: "account.signed_in" | "account.sign_in_failed") =>
    db.select().from(S.workflow_events).where(eq(S.workflow_events.event_type, type)).orderBy(S.workflow_events.sequence).all();

  it("records a sign-in with the address it came from", () => {
    const { db, nikki } = seed();
    signIn(db, { email: "nikki.parker@tsico.com", password: PASSWORD, address: "203.0.113.7" }, NOW);
    expect(of(db, "account.signed_in")).toEqual([expect.objectContaining({ actor_id: "nikki.parker", related_object_id: nikki.person_id, metadata: { address: "203.0.113.7" } })]);
  });

  it("records a refusal naming the account only when the email is one, and never what was typed", () => {
    const { db, nikki } = seed();
    signIn(db, { email: "nikki.parker@tsico.com", password: "a wrong but long password", address: "203.0.113.7" }, NOW);
    signIn(db, { email: "my secret password typed in the wrong box", password: "x", address: "198.51.100.2" }, NOW);
    const [known, unknown] = of(db, "account.sign_in_failed");
    expect(known).toMatchObject({ actor_id: "nikki.parker", related_object_id: nikki.person_id, metadata: { address: "203.0.113.7", known_account: true } });
    expect(unknown).toMatchObject({ actor_type: "system", actor_id: "auth.signIn", related_object_id: null, metadata: { address: "198.51.100.2", known_account: false } });
    const stored = JSON.stringify(of(db, "account.sign_in_failed"));
    for (const typed of ["wrong but long", "secret password", "wrong box"]) expect(stored).not.toContain(typed);
  });

  it("stops writing refusals past the caps, per account and all told, until the window moves", () => {
    const { db } = seed();
    for (let i = 0; i < SIGN_IN_FAILED_CAP.per_account + 5; i++) signIn(db, { email: "nikki.parker@tsico.com", password: "nope", address: `10.0.0.${i}` }, NOW);
    expect(of(db, "account.sign_in_failed")).toHaveLength(SIGN_IN_FAILED_CAP.per_account);
    for (let i = 0; i < SIGN_IN_FAILED_CAP.total + 20; i++) signIn(db, { email: `nobody${i}@example.com`, password: "nope", address: `10.1.0.${i % 250}` }, NOW);
    expect(of(db, "account.sign_in_failed")).toHaveLength(SIGN_IN_FAILED_CAP.total);
    const later = new Date(NOW.getTime() + SIGN_IN_FAILED_CAP.window_ms + 60_000);
    expect(signIn(db, { email: "nikki.parker@tsico.com", password: "nope" }, later).ok).toBe(false);
    expect(of(db, "account.sign_in_failed")).toHaveLength(SIGN_IN_FAILED_CAP.total + 1);
  }, 60_000);
});

describe("password accounts", () => {
  afterEach(() => keepCountersIn(null));
  const at = (ms: number) => new Date(NOW.getTime() + ms);

  it("refuses passwords people guess first, and ones made of the person's own name or email", () => {
    expect(passwordProblem("password1234")).toMatch(/guess first/);
    expect(passwordProblem("aaaaaaaaaaaaaa")).toMatch(/guess first/);
    expect(passwordProblem("NikkiParker2026", { name: "Nikki Parker", email: "nikki.parker@tsico.com" })).toMatch(/too close/);
    expect(passwordProblem("nikki.parker!!", { email: "nikki.parker@tsico.com" })).toMatch(/too close/);
    expect(passwordProblem("tsirfx2026!!")).toMatch(/too close/);
    expect(passwordProblem("Nikki likes long walks by the river", { name: "Nikki Parker" })).toBeNull();
    expect(passwordProblem(PASSWORD)).toBeNull();
  });

  it("locks an account for 15 minutes after ten wrong passwords in 15 minutes, the right one included", () => {
    const { db, nikki } = seed();
    for (let i = 0; i < ACCOUNT_LOCK.tries; i++) expect(signIn(db, { email: "nikki.parker@tsico.com", password: "wrong wrong wrong" }, at(i * 1000)).message).toBe("That email and password do not match.");
    const locked = signIn(db, { email: "nikki.parker@tsico.com", password: PASSWORD }, at(60_000));
    expect(locked).toMatchObject({ ok: false, message: LOCKED });
    expect(locked).not.toHaveProperty("session");
    const ev = db.select().from(S.workflow_events).where(eq(S.workflow_events.event_type, "account.locked")).all();
    expect(ev).toHaveLength(1);
    expect(ev[0]).toMatchObject({ actor_type: "system", actor_id: "auth.signIn", related_object_id: nikki.person_id });
    // The super admin hears of it on Today while it lasts.
    expect(lockedAccounts(db, at(60_000)).map((l) => l.name)).toEqual(["Nikki Parker"]);
    expect(openActs(db, { ids: [personId(nikki.person_id)], keeper: true }, at(60_000)).some((a) => a.id === `sign_in_locked:${nikki.person_id}`)).toBe(true);
    expect(openActs(db, { ids: [personId(nikki.person_id)], keeper: false }, at(60_000)).some((a) => a.kind === "sign_in_locked")).toBe(false);
    // The lock runs 15 minutes from the tenth try, then the right password works and clears the count.
    const tenth = (ACCOUNT_LOCK.tries - 1) * 1000;
    expect(signIn(db, { email: "nikki.parker@tsico.com", password: PASSWORD }, at(tenth + ACCOUNT_LOCK.lock_ms - 1)).message).toBe(LOCKED);
    expect(signIn(db, { email: "nikki.parker@tsico.com", password: PASSWORD }, at(tenth + ACCOUNT_LOCK.lock_ms)).ok).toBe(true);
    expect(db.select().from(S.accounts).where(eq(S.accounts.person_id, nikki.person_id)).get()).toMatchObject({ failed_count: 0, locked_until: null });
    expect(lockedAccounts(db, at(tenth + ACCOUNT_LOCK.lock_ms))).toEqual([]);
  });

  it("counts wrong passwords that come in while locked, without moving the lock", () => {
    const { db, nikki } = seed();
    const email = "nikki.parker@tsico.com";
    for (let i = 0; i < ACCOUNT_LOCK.tries; i++) signIn(db, { email, password: "wrong wrong wrong" }, at(i * 1000));
    const before = db.select().from(S.accounts).where(eq(S.accounts.person_id, nikki.person_id)).get()!;
    for (let i = 0; i < 3; i++) expect(signIn(db, { email, password: "still guessing" }, at(60_000 + i)).message).toBe(LOCKED);
    // The right password while locked isn't a guess, so it isn't counted.
    signIn(db, { email, password: PASSWORD }, at(70_000));
    const after = db.select().from(S.accounts).where(eq(S.accounts.person_id, nikki.person_id)).get()!;
    expect(after).toMatchObject({ failed_count: ACCOUNT_LOCK.tries + 3, failed_since: before.failed_since, locked_until: before.locked_until });
    expect(lockedAccounts(db, at(70_000))).toEqual([expect.objectContaining({ tries: ACCOUNT_LOCK.tries + 3 })]);
    const act = openActs(db, { ids: [personId(nikki.person_id)], keeper: true }, at(70_000)).find((a) => a.kind === "sign_in_locked")!;
    expect(act.formKind).toBe("unlock_account");
    expect(act.evidenceSummary).toContain("Since then, 3 more have come in.");
    expect(act.evidenceSummary).toContain("only a super admin can");
    expect(lockedTries(ACCOUNT_LOCK.tries)).toBe("Ten wrong passwords in 15 minutes locked this account.");
    expect(lockedTries(ACCOUNT_LOCK.tries + 1)).toMatch(/1 more has come in\.$/);
  });

  it("lets a super admin unlock early, on the record, and says so when there's nothing to unlock", () => {
    const { db, nikki } = seed();
    const email = "nikki.parker@tsico.com";
    expect(unlockAccount(db, { person_id: nikki.person_id, actor_id: "connor.laughlin" }, at(0))).toMatchObject({ ok: false, message: "Nikki Parker's sign-in is not locked." });
    for (let i = 0; i < ACCOUNT_LOCK.tries; i++) signIn(db, { email, password: "wrong wrong wrong" }, at(i * 1000));
    expect(unlockAccount(db, { person_id: nikki.person_id, actor_id: "connor.laughlin" }, at(30_000))).toMatchObject({ ok: true, message: "Nikki Parker can sign in again." });
    expect(db.select().from(S.accounts).where(eq(S.accounts.person_id, nikki.person_id)).get()).toMatchObject({ failed_count: 0, failed_since: null, locked_until: null });
    const ev = db.select().from(S.workflow_events).where(eq(S.workflow_events.event_type, "account.unlocked")).get();
    expect(ev).toMatchObject({ actor_id: "connor.laughlin", related_object_id: nikki.person_id });
    expect(ev!.metadata).toMatchObject({ name: "Nikki Parker", tries: ACCOUNT_LOCK.tries });
    expect(lockedAccounts(db, at(30_000))).toEqual([]);
    expect(signIn(db, { email, password: PASSWORD }, at(31_000)).ok).toBe(true);
  });

  it("still lets the person in from an address they signed in from lately, so guesses from elsewhere can't keep them out", () => {
    const { db, nikki } = seed();
    const A = "203.0.113.7";
    const B = "198.51.100.9";
    expect(signIn(db, { email: "nikki.parker@tsico.com", password: PASSWORD, address: A }, at(-86_400_000)).ok).toBe(true);
    for (let i = 0; i < ACCOUNT_LOCK.tries; i++) signIn(db, { email: "nikki.parker@tsico.com", password: "wrong wrong wrong", address: B }, at(i * 1000));
    // From the guessing address, and with no address at all, the right password is still locked out.
    expect(signIn(db, { email: "nikki.parker@tsico.com", password: PASSWORD, address: B }, at(60_000)).message).toBe(LOCKED);
    expect(signIn(db, { email: "nikki.parker@tsico.com", password: PASSWORD }, at(60_000)).message).toBe(LOCKED);
    // From her own address, a wrong password is still refused as locked, and the right one signs her in and lifts the lock.
    expect(signIn(db, { email: "nikki.parker@tsico.com", password: "wrong wrong wrong", address: A }, at(61_000)).message).toBe(LOCKED);
    expect(signIn(db, { email: "nikki.parker@tsico.com", password: PASSWORD, address: A }, at(62_000)).ok).toBe(true);
    expect(lockedAccounts(db, at(62_000))).toEqual([]);
    expect(nikki).toBeTruthy();
  });

  it("never trusts an address the proxy did not name", () => {
    const { db } = seed();
    expect(signIn(db, { email: "nikki.parker@tsico.com", password: PASSWORD, address: "local" }, at(-1000)).ok).toBe(true);
    for (let i = 0; i < ACCOUNT_LOCK.tries; i++) signIn(db, { email: "nikki.parker@tsico.com", password: "wrong wrong wrong", address: "local" }, at(i * 1000));
    expect(signIn(db, { email: "nikki.parker@tsico.com", password: PASSWORD, address: "local" }, at(60_000)).message).toBe(LOCKED);
  });

  it("forgets an address after 30 days", () => {
    const { db } = seed();
    const A = "203.0.113.7";
    expect(signIn(db, { email: "nikki.parker@tsico.com", password: PASSWORD, address: A }, at(-31 * 86_400_000)).ok).toBe(true);
    for (let i = 0; i < ACCOUNT_LOCK.tries; i++) signIn(db, { email: "nikki.parker@tsico.com", password: "wrong wrong wrong", address: "198.51.100.9" }, at(i * 1000));
    expect(signIn(db, { email: "nikki.parker@tsico.com", password: PASSWORD, address: A }, at(60_000)).message).toBe(LOCKED);
  });

  it("locks an email nobody owns the same way, so the lock says nothing about who has an account", () => {
    const { db } = seed();
    keepCountersIn(db.$client);
    for (let i = 0; i < ACCOUNT_LOCK.tries; i++) expect(signIn(db, { email: "nobody@tsico.com", password: "wrong wrong wrong" }, at(i)).message).toBe("That email and password do not match.");
    expect(signIn(db, { email: "Nobody@tsico.com", password: "wrong wrong wrong" }, at(100)).message).toBe(LOCKED);
    // Only a digest of the email is kept.
    expect(JSON.stringify(db.$client.prepare("SELECT * FROM request_counters").all())).not.toContain("nobody");
  });

  it("lets a new sign-in link clear a lock", () => {
    const { db, nikki, first } = seed();
    const admin = sessionPerson(db, first.session, NOW)!;
    const m = db.insert(S.people).values({ name: "Mo Lee", email: "mo.lee@tsico.com" }).returning().get();
    const link = invite(db, { person_id: m.person_id, role: "writer", actor_id: admin.actorId }, NOW).token!;
    acceptInvite(db, { token: link, password: PASSWORD }, NOW);
    for (let i = 0; i < ACCOUNT_LOCK.tries; i++) signIn(db, { email: "mo.lee@tsico.com", password: "nope nope nope" }, at(i));
    expect(signIn(db, { email: "mo.lee@tsico.com", password: PASSWORD }, at(20)).message).toBe(LOCKED);
    const again = invite(db, { person_id: m.person_id, role: "writer", actor_id: admin.actorId }, at(30)).token!;
    expect(acceptInvite(db, { token: again, password: "a different long sentence" }, at(40)).ok).toBe(true);
    expect(signIn(db, { email: "mo.lee@tsico.com", password: "a different long sentence" }, at(50)).ok).toBe(true);
    expect(nikki).toBeTruthy();
  });

  it("ends a session after a week unused, and after 30 days whatever happens", () => {
    const { db } = seed();
    const s = signIn(db, { email: "nikki.parker@tsico.com", password: PASSWORD }, NOW).session!;
    const day = 86_400_000;
    expect(sessionPerson(db, s, at(6 * day))).not.toBeNull();
    // Used every six days, it lives to day 30 and no further.
    for (let d = 12; d < 30; d += 6) expect(sessionPerson(db, s, at(d * day))).not.toBeNull();
    expect(sessionPerson(db, s, at(30 * day + 1000))).toBeNull();
    const idle = signIn(db, { email: "nikki.parker@tsico.com", password: PASSWORD }, NOW).session!;
    expect(sessionPerson(db, idle, at(7 * day + 1000))).toBeNull();
  });

  it("changes a person's own password: the current one first, then every other session ends", () => {
    const { db, nikki } = seed();
    const a = signIn(db, { email: "nikki.parker@tsico.com", password: PASSWORD }, NOW).session!;
    const b = signIn(db, { email: "nikki.parker@tsico.com", password: PASSWORD }, NOW).session!;
    expect(changePassword(db, { person_id: nikki.person_id, current: "not it at all", next: "a brand new sentence" }, NOW).message).toBe("Your current password is not right.");
    expect(changePassword(db, { person_id: nikki.person_id, current: PASSWORD, next: PASSWORD }, NOW).message).toMatch(/current password/);
    expect(changePassword(db, { person_id: nikki.person_id, current: PASSWORD, next: "password1234" }, NOW).message).toMatch(/guess first/);
    const r = changePassword(db, { person_id: nikki.person_id, current: PASSWORD, next: "a brand new sentence" }, NOW);
    expect(r.ok).toBe(true);
    expect(sessionPerson(db, a, NOW)).toBeNull();
    expect(sessionPerson(db, b, NOW)).toBeNull();
    expect(sessionPerson(db, r.session, NOW)).not.toBeNull();
    expect(signIn(db, { email: "nikki.parker@tsico.com", password: "a brand new sentence" }, NOW).ok).toBe(true);
    expect(db.select().from(S.workflow_events).where(eq(S.workflow_events.event_type, "account.password_changed")).all()).toHaveLength(1);
  });
});
