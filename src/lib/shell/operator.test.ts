import { beforeEach, describe, expect, it, vi } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";

// G-08 (D-183): the operator keeps the platform; OPERATOR_EMAILS names them, nothing in the app does.
const state = vi.hoisted(() => ({ db: null as unknown as Db, me: null as null | { personId: string; actorId: string; name: string; email: string | null; role: string } }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => ({ value: "t" }) }), headers: async () => ({ get: () => null }) }));
vi.mock("react", async (orig) => ({ ...(await orig<typeof import("react")>()), cache: <T,>(fn: T) => fn }));
vi.mock("@/lib/domain/db", async (orig) => ({ ...(await orig<typeof import("@/lib/domain/db")>()), getDb: () => state.db }));
vi.mock("@/lib/today/acts", () => ({ openActs: () => [] }));
vi.mock("@/lib/auth/accounts", () => ({ sessionPerson: () => state.me }));

import { emailTouchesList, isOperator, listedEmail, operatorEmails, operatorOnly, operatorWho, personOnList } from "./operator";
import { operator, operatorWhoCan, seesOperatorEdits, superAdmin } from "./me";

const LIST = ["connor@example.com"];

function seed() {
  const db = openDb(":memory:");
  const connor = db.insert(S.people).values({ name: "Connor Laughlin", email: "Connor@Example.com " }).returning().get();
  const nikki = db.insert(S.people).values({ name: "Nikki Parker", email: "nikki@example.com" }).returning().get();
  db.insert(S.accounts).values([
    { person_id: connor.person_id, actor_id: "a-connor", role: "super_admin" },
    { person_id: nikki.person_id, actor_id: "a-nikki", role: "super_admin" },
  ]).run();
  return { db, connor, nikki };
}

describe("the operator list", () => {
  it("reads OPERATOR_EMAILS trimmed and lowercased, and is null while unset or blank", () => {
    expect(operatorEmails(undefined)).toBeNull();
    expect(operatorEmails(" , ")).toBeNull();
    expect(operatorEmails(" Connor@Example.com, jo@example.com ,connor@example.com")).toEqual(["connor@example.com", "jo@example.com"]);
  });

  it("matches an email on the list and fails closed on none", () => {
    expect(listedEmail(" CONNOR@example.com", LIST)).toBe(true);
    expect(listedEmail("nikki@example.com", LIST)).toBe(false);
    expect(listedEmail(null, LIST)).toBe(false);
    expect(listedEmail("", LIST)).toBe(false);
  });
});

describe("who operates", () => {
  it("is every super admin while the list is unset, as before G-08", () => {
    const { db } = seed();
    expect(isOperator(db, { role: "super_admin", email: null }, { list: null, signedIn: true })).toBe(true);
    expect(isOperator(db, { role: "super_admin", email: null }, { list: null, signedIn: false })).toBe(true);
    expect(isOperator(db, { role: "writer", email: "connor@example.com" }, { list: null, signedIn: true })).toBe(false);
  });

  it("is a signed-in super admin on the list, and nobody with sign-in off", () => {
    const { db } = seed();
    expect(isOperator(db, { role: "super_admin", email: "connor@example.com" }, { list: LIST, signedIn: true })).toBe(true);
    expect(isOperator(db, { role: "super_admin", email: "nikki@example.com" }, { list: LIST, signedIn: true })).toBe(false);
    expect(isOperator(db, { role: "super_admin", email: null }, { list: LIST, signedIn: true })).toBe(false);
    expect(isOperator(db, { role: "writer", email: "connor@example.com" }, { list: LIST, signedIn: true })).toBe(false);
    expect(isOperator(db, { role: "super_admin", email: "connor@example.com" }, { list: LIST, signedIn: false })).toBe(false);
  });

  it("never lets an agent operate, even for a listed person", () => {
    const { db } = seed();
    expect(isOperator(db, { role: "super_admin", email: "connor@example.com", actor_type: "integration" }, { list: LIST, signedIn: true })).toBe(false);
    expect(isOperator(db, { role: "super_admin", email: null, actor_type: "integration" }, { list: null, signedIn: true })).toBe(false);
  });

  it("fails closed when a second account has the same address, and ignores a People row that can't sign in", () => {
    const { db } = seed();
    const other = db.insert(S.people).values({ name: "Someone Else", email: "connor@example.com" }).returning().get();
    expect(isOperator(db, { role: "super_admin", email: "connor@example.com" }, { list: LIST, signedIn: true })).toBe(true);
    db.insert(S.accounts).values({ person_id: other.person_id, actor_id: "a-other", role: "super_admin" }).run();
    expect(isOperator(db, { role: "super_admin", email: "connor@example.com" }, { list: LIST, signedIn: true })).toBe(false);
  });

  it("names operators from People, never by address", () => {
    const { db } = seed();
    expect(operatorWho(db, LIST)).toBe("Connor Laughlin");
    expect(operatorWho(db, ["nobody@example.com"])).toBe("the platform's operator");
    expect(operatorOnly("Connor Laughlin")).not.toMatch(/@/);
  });
});

describe("changes that would make or unmake an operator", () => {
  it("counts an email moved onto or off the list, and nothing while it is unset", () => {
    expect(emailTouchesList("nikki@example.com", "Connor@example.com", LIST)).toBe(true);
    expect(emailTouchesList("connor@example.com", "connor.l@example.com", LIST)).toBe(true);
    expect(emailTouchesList(null, "connor@example.com", LIST)).toBe(true);
    expect(emailTouchesList("connor@example.com", " CONNOR@example.com", LIST)).toBe(false);
    expect(emailTouchesList("nikki@example.com", "nikki.p@example.com", LIST)).toBe(false);
    expect(emailTouchesList("nikki@example.com", "connor@example.com", null)).toBe(false);
  });

  it("knows an operator's row by id or by the address about to be theirs", () => {
    const { db, connor, nikki } = seed();
    expect(personOnList(db, { person_id: connor.person_id }, LIST)).toBe(true);
    expect(personOnList(db, { person_id: nikki.person_id }, LIST)).toBe(false);
    expect(personOnList(db, { person_id: nikki.person_id, email: "connor@example.com" }, LIST)).toBe(true);
    expect(personOnList(db, { person_id: connor.person_id }, null)).toBe(false);
  });
});

describe("the operator() gate", () => {
  beforeEach(() => {
    vi.unstubAllEnvs();
    vi.stubEnv("SIGN_IN", "on");
    vi.stubEnv("OPERATOR_EMAILS", "");
    const { db, connor, nikki } = seed();
    state.db = db;
    state.me = { personId: nikki.person_id, actorId: "a-nikki", name: "Nikki Parker", email: nikki.email, role: "super_admin" };
    void connor;
  });

  it("is the super admin gate while OPERATOR_EMAILS is unset", async () => {
    expect((await operator()).ok).toBe(true);
    expect(await seesOperatorEdits()).toBe(true);
    expect(operatorWhoCan()).toBe("a super admin");
  });

  it("refuses a super admin off the list, naming the operator, and keeps their super admin edits", async () => {
    vi.stubEnv("OPERATOR_EMAILS", "connor@example.com");
    expect(await operator()).toMatchObject({ ok: false, code: "operator", message: expect.stringContaining("Only Connor Laughlin can change this") });
    expect(await seesOperatorEdits()).toBe(false);
    expect((await superAdmin()).ok).toBe(true);
    expect(operatorWhoCan()).toBe("Connor Laughlin");
  });

  it("lets the listed super admin through", async () => {
    vi.stubEnv("OPERATOR_EMAILS", "connor@example.com");
    state.me = { personId: "p-c", actorId: "a-connor", name: "Connor Laughlin", email: "Connor@Example.com ", role: "super_admin" };
    expect((await operator()).ok).toBe(true);
    expect(await seesOperatorEdits()).toBe(true);
  });

  it("refuses a listed writer as a super admin edit first", async () => {
    vi.stubEnv("OPERATOR_EMAILS", "connor@example.com");
    state.me = { personId: "p-c", actorId: "a-connor", name: "Connor Laughlin", email: "connor@example.com", role: "writer" };
    expect(await operator()).toMatchObject({ ok: false, code: "super_admin" });
  });
});
