import { afterEach, describe, expect, it, vi } from "vitest";
import { openDb } from "@/lib/domain/db";
import { accounts, people } from "@/lib/domain/schema";
import { principalForJob } from "./principal";
import { isActionRefusal } from "./refusal";

// WO-ask step 0a: a job acts for the person in its payload, read again when it runs, never the demo actor.

function setup() {
  const db = openDb(":memory:");
  const joanna = db.insert(people).values({ name: "Joanna Neal" }).returning().get();
  const lee = db.insert(people).values({ name: "Lee Off" }).returning().get();
  db.insert(accounts)
    .values([
      { person_id: joanna.person_id, actor_id: "joanna.neal", role: "writer" },
      { person_id: lee.person_id, actor_id: "lee.off", role: "super_admin", turned_off_at: "2026-10-01T00:00:00.000Z" },
    ])
    .run();
  return { db, joanna };
}

const job = (payload: Record<string, unknown>) => ({ payload, correlation_id: "owner_fill-r1-1" });

describe("principalForJob", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("acts for the person in the payload, with their account's role", () => {
    const { db, joanna } = setup();
    expect(principalForJob(db, job({ actor_id: "joanna.neal" }))).toEqual({
      ok: true,
      principal: { person_id: joanna.person_id, actor_id: "joanna.neal", role: "writer", via: "button", correlation_id: "owner_fill-r1-1" },
    });
  });

  it("refuses a turned-off account, with sign-in on or off", () => {
    const { db } = setup();
    for (const on of ["on", ""]) {
      vi.stubEnv("SIGN_IN", on);
      const r = principalForJob(db, job({ actor_id: "lee.off" }));
      expect(r).toMatchObject({ ok: false, code: "not_allowed" });
      expect(isActionRefusal(r)).toBe(true);
    }
  });

  it("refuses a job with nobody on it", () => {
    const { db } = setup();
    expect(principalForJob(db, job({}))).toMatchObject({ ok: false, code: "not_allowed" });
    expect(principalForJob(db, job({ actor_id: "  " }))).toMatchObject({ ok: false, code: "not_allowed" });
  });

  it("refuses someone with no account once sign-in is on; with it off they are the demo super admin", () => {
    const { db } = setup();
    vi.stubEnv("SIGN_IN", "on");
    expect(principalForJob(db, job({ actor_id: "nikki.parker" }))).toMatchObject({ ok: false, code: "not_allowed" });
    vi.stubEnv("SIGN_IN", "");
    expect(principalForJob(db, job({ actor_id: "nikki.parker" }))).toMatchObject({ ok: true, principal: { actor_id: "nikki.parker", role: "super_admin" } });
  });

  it("keeps how the act arrived when the payload says", () => {
    const { db } = setup();
    expect(principalForJob(db, job({ actor_id: "joanna.neal", via: "ask" }))).toMatchObject({ principal: { via: "ask" } });
    expect(principalForJob(db, job({ actor_id: "joanna.neal", via: "anything" }))).toMatchObject({ principal: { via: "button" } });
  });
});
