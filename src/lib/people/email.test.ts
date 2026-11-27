import { describe, expect, it } from "vitest";
import Database from "better-sqlite3";
import { acceptInvite, hashPassword, invite, signIn } from "@/lib/auth/accounts";
import { openDb } from "@/lib/domain/db";
import { accounts, people } from "@/lib/domain/schema";
import { addPerson } from "./directory";
import { emailKey, emailKeyOrNull, sameEmail } from "./email";
import { emailIn, emailIs } from "./email-sql";
import { countEmailTwins } from "./email-twins";

// Two addresses are one with case and spaces at the ends set aside, in code and in SQL alike.

describe("emailKey", () => {
  it("sets aside case and spaces at the ends, and nothing else", () => {
    expect(emailKey("  Joana.Silva@TSI.com ")).toBe("joana.silva@tsi.com");
    expect(emailKey("ÉLODIE@Example.com")).toBe("élodie@example.com");
    expect(emailKey("joana silva@tsi.com")).toBe("joana silva@tsi.com");
  });

  it("reads a blank address as none, and two missing addresses as not the same", () => {
    expect(emailKeyOrNull("   ")).toBeNull();
    expect(emailKeyOrNull(null)).toBeNull();
    expect(sameEmail(null, null)).toBe(false);
    expect(sameEmail("", " ")).toBe(false);
    expect(sameEmail("Joana@TSI.com", " joana@tsi.com")).toBe(true);
    expect(sameEmail("joana@tsi.com", "joan@tsi.com")).toBe(false);
  });
});

describe("the database reads the same key", () => {
  it("finds a stored address by any case and spacing, letters past A to Z too", () => {
    const db = openDb(":memory:");
    const elodie = db.insert(people).values({ name: "Élodie Martin", email: " Élodie@Example.com" }).returning().get();
    const ids = (w: ReturnType<typeof emailIs>) => db.select({ id: people.person_id }).from(people).where(w).all().map((r) => r.id);
    // SQLite's own lower() leaves É as it is, so this lookup missed her before.
    expect(ids(emailIs(people.email, "élodie@example.com"))).toEqual([elodie.person_id]);
    expect(ids(emailIn(people.email, ["nobody@example.com", "ÉLODIE@EXAMPLE.COM "]))).toEqual([elodie.person_id]);
    expect(ids(emailIs(people.email, "elodie@example.com"))).toEqual([]);
  });

  it("signs a person in by their address in any case", () => {
    const db = openDb(":memory:");
    const p = db.insert(people).values({ name: "Élodie Martin", email: "élodie@example.com" }).returning().get();
    const { token } = invite(db, { person_id: p.person_id, role: "writer", actor_id: "nikki.parker" });
    expect(acceptInvite(db, { token: token!, password: "a long enough password 2026" }).ok).toBe(true);
    expect(signIn(db, { email: " ÉLODIE@Example.com", password: "a long enough password 2026" }).ok).toBe(true);
  });

  it("lets two sign-ins set up under one address before this each sign in with their own password", () => {
    const db = openDb(":memory:");
    const [a, b] = db.insert(people).values([{ name: "Élodie Martin", email: "élodie@example.com" }, { name: "Elodie M", email: "ÉLODIE@example.com" }]).returning().all();
    // Set up directly: an invite now refuses the second, as someone else signs in with that address.
    db.insert(accounts).values([
      { person_id: a.person_id, actor_id: "elodie.martin", role: "writer", password_hash: hashPassword("the first long password 2026") },
      { person_id: b.person_id, actor_id: "elodie.m", role: "writer", password_hash: hashPassword("the second long password 2026") },
    ]).run();
    expect(invite(db, { person_id: b.person_id, role: "writer", actor_id: "nikki.parker" }).message).toBe("Someone else signs in with ÉLODIE@example.com.");
    expect(signIn(db, { email: "élodie@example.com", password: "the first long password 2026" }).ok).toBe(true);
    expect(signIn(db, { email: "élodie@example.com", password: "the second long password 2026" }).ok).toBe(true);
    expect(signIn(db, { email: "élodie@example.com", password: "neither of the two passwords" }).ok).toBe(false);
    // A miss counts on both, so ten misses lock both and the lock holds for either password.
    for (let i = 0; i < 10; i++) signIn(db, { email: "élodie@example.com", password: "neither of the two passwords" });
    expect(signIn(db, { email: "élodie@example.com", password: "the second long password 2026" }).ok).toBe(false);
  });

  it("does not add the same person twice under one address in another case", () => {
    const db = openDb(":memory:");
    expect(addPerson(db, { name: "Élodie Martin", email: "élodie@example.com", actor_id: "nikki.parker" }).ok).toBe(true);
    expect(addPerson(db, { name: "Élodie Martin", email: "ÉLODIE@example.com", actor_id: "nikki.parker" }).ok).toBe(false);
  });
});

describe("the read-only count before merge", () => {
  it("counts shared addresses, the newly shared, and those two sign-ins share; never an address", () => {
    const db = openDb(":memory:");
    const [a, b] = db.insert(people).values([{ name: "A", email: "élodie@example.com" }, { name: "B", email: "ÉLODIE@example.com" }]).returning().all();
    db.insert(people).values([{ name: "C", email: "joana@tsi.com" }, { name: "D", email: "Joana@TSI.com" }, { name: "E", email: "neil@tsi.com" }, { name: "F", email: " " }]).run();
    db.insert(accounts).values([{ person_id: a.person_id, actor_id: "a", role: "writer" }, { person_id: b.person_id, actor_id: "b", role: "writer" }]).run();
    const file = db.$client as unknown as Database.Database;
    expect(countEmailTwins(file)).toEqual({ people: 5, shared: 2, newlyShared: 1, sharedBySignIns: 1 });
  });
});
