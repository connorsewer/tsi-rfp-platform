import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import { accounts, people } from "@/lib/domain/schema";
import { jobActor, jobStopped } from "./principal";

// D-629: a job acts for the person its payload names, read in one place; the queue stops it only when that person was turned off (D-609).

function setup() {
  const db = openDb(":memory:");
  const ana = db.insert(people).values({ name: "Ana Ruiz" }).returning().get();
  const lee = db.insert(people).values({ name: "Lee Off" }).returning().get();
  db.insert(accounts)
    .values([
      { person_id: ana.person_id, actor_id: "ana.ruiz", role: "writer" },
      { person_id: lee.person_id, actor_id: "lee.off", role: "super_admin", turned_off_at: "2026-10-01T00:00:00.000Z" },
    ])
    .run();
  return db;
}

const job = (payload: Record<string, unknown>) => ({ payload });

describe("who a job acts for (D-629)", () => {
  it("is the person the payload names, or nobody for a job Signet started itself", () => {
    expect(jobActor(job({ actor_id: " ana.ruiz " }))).toBe("ana.ruiz");
    expect(jobActor(job({}))).toBeNull();
    expect(jobActor(job({ actor_id: "  " }))).toBeNull();
    expect(jobActor(job({ actor_id: 7 }))).toBeNull();
  });

  it("stops only a job whose person was turned off; nobody, or a name with no account, still runs", () => {
    const db = setup();
    expect(jobStopped(db, job({ actor_id: "lee.off" }))).toMatchObject({ code: "not_allowed" });
    expect(jobStopped(db, job({ actor_id: "ana.ruiz" }))).toBeNull();
    expect(jobStopped(db, job({ actor_id: "chain.reread" }))).toBeNull();
    expect(jobStopped(db, job({}))).toBeNull();
  });
});
