import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { acceptInvite, accountsByPerson, actorIdFor, firstSuperAdmin, invite, inviteFor, passwordOk, hashPassword, safeNext, sessionPerson, setRole, SIGN_IN_FAILED_CAP, signIn, signOut, signOutEverywhere, superAdminCount, teamAccounts, turnOff } from "./accounts";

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

describe("Settings › Team list (D-166)", () => {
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

describe("sign-ins on the record (G-05)", () => {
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
