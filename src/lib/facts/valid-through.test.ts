import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { writeFactRows } from "@/lib/retrieve/import";
import { nextCheckWords } from "./next-check";
import { REGISTRY_REVERSERS } from "./registry-undo";
import { addFact, confirmFact, factStewardship, setFactOwner } from "./stewardship";

const by = { principal: { person_id: "p", actor_id: "p", role: "writer", via: "button", correlation_id: "u" }, undoes_turn: "t1" } as unknown as Parameters<(typeof REGISTRY_REVERSERS)["fact.owner_set"]>[2];
const DAY = 86_400_000;
const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);

function withLicense(cycle: number | null = 365) {
  const db = openDb(":memory:");
  db.insert(S.people).values([{ person_id: "p-ana", name: "Ana Keeper", email: "ana@example.test" }, { person_id: "ana.keeper", name: "Ana Keeper Login", email: "ana.k@example.test" }]).run();
  const { fact_id } = addFact(db, { label: "License: Westland, Collection Agency License", value_text: "CA-0001", where: "Licensing matrix", owner_id: "p-ana", actor_id: "ana.keeper" });
  setFactOwner(db, { fact_id: fact_id!, owner_id: "p-ana", backup_id: null, review_every_days: cycle, actor_id: "ana.keeper" });
  const steward = (now = Date.now()) => factStewardship(db, now).get(fact_id!)!;
  const lastSet = () => db.select().from(S.workflow_events).all().filter((e) => e.event_type === "fact.owner_set").at(-1)!;
  return { db, fact_id: fact_id!, steward, lastSet };
}

describe("a fact with a valid-through day (D-640)", () => {
  it("is next checked on that day, not by its cycle, and a check before then does not move it", () => {
    const { db, fact_id, steward } = withLicense(365);
    const ends = day(Date.now() + 40 * DAY);
    expect(setFactOwner(db, { fact_id, owner_id: "p-ana", backup_id: null, valid_through: ends, actor_id: "ana.keeper" })).toMatchObject({ ok: true, message: expect.stringMatching(/^Valid through /) });
    expect(steward()).toMatchObject({ valid_through: ends, state: "current" });
    expect(steward().due_at!.slice(0, 10)).toBe(ends);
    confirmFact(db, { fact_id, actor_id: "ana.keeper" });
    expect(steward().due_at!.slice(0, 10)).toBe(ends);
    // The day after it runs out, it is due, even though someone said it still holds.
    expect(steward(Date.now() + 41 * DAY).state).toBe("due");
  });

  it("falls due on its day even on Never, and reads its day, not Never", () => {
    const { db, fact_id, steward } = withLicense(null);
    expect(nextCheckWords(steward(), "America/New_York")).toBe("Never");
    const ends = day(Date.now() + 10 * DAY);
    setFactOwner(db, { fact_id, owner_id: "p-ana", backup_id: null, valid_through: ends, actor_id: "ana.keeper" });
    expect(nextCheckWords(steward(), "America/New_York")).not.toBe("Never");
    expect(steward(Date.now() + 11 * DAY).state).toBe("due");
  });

  it("waits on a first check when nobody ever checked or dated it, day or not", () => {
    const db = openDb(":memory:");
    db.insert(S.people).values([{ person_id: "ana.keeper", name: "Ana Keeper Login" }]).run();
    const { fact_id } = addFact(db, { label: "Permit number", value_text: "P-1", where: "", owner_id: "ana.keeper", actor_id: "ana.keeper", confirm: false });
    setFactOwner(db, { fact_id: fact_id!, owner_id: "ana.keeper", backup_id: null, valid_through: day(Date.now() + 300 * DAY), actor_id: "ana.keeper" });
    expect(factStewardship(db).get(fact_id!)).toMatchObject({ due_at: null, state: "due" });
  });

  it("refuses a day that is not a calendar day, and keeps its day when the act leaves it out", () => {
    const { db, fact_id, steward } = withLicense();
    expect(setFactOwner(db, { fact_id, owner_id: "p-ana", backup_id: null, valid_through: "2027-02-30", actor_id: "ana.keeper" })).toMatchObject({ ok: false });
    setFactOwner(db, { fact_id, owner_id: "p-ana", backup_id: null, valid_through: "2027-12-31", actor_id: "ana.keeper" });
    setFactOwner(db, { fact_id, owner_id: "p-ana", backup_id: null, review_every_days: 90, actor_id: "ana.keeper" });
    expect(steward().valid_through).toBe("2027-12-31");
  });

  it("Undo puts back the day it had, and an older event without a day leaves the day alone", () => {
    const { db, fact_id, steward, lastSet } = withLicense();
    setFactOwner(db, { fact_id, owner_id: "p-ana", backup_id: null, valid_through: "2027-06-30", actor_id: "ana.keeper" });
    setFactOwner(db, { fact_id, owner_id: "p-ana", backup_id: null, valid_through: "2028-06-30", actor_id: "ana.keeper" });
    expect(REGISTRY_REVERSERS["fact.owner_set"](db, lastSet(), by)).toEqual({ ok: true });
    expect(steward().valid_through).toBe("2027-06-30");

    const old = { ...lastSet(), metadata: { owner_id: "p-ana", backup_id: null, review_every_days: 365, previous_owner_id: null, previous_backup_id: null, previous_review_every_days: 365, updated_at: "x", updated_at_before: "y" } };
    expect(REGISTRY_REVERSERS["fact.owner_set"](db, old, by)).toEqual({ ok: true });
    expect(steward().valid_through).toBe("2027-06-30");
  });

  it("stays through a registry file import, which rewrites only the KB's own rows", () => {
    const { db, fact_id, steward } = withLicense();
    setFactOwner(db, { fact_id, owner_id: "p-ana", backup_id: null, valid_through: "2027-06-30", actor_id: "ana.keeper" });
    writeFactRows(db, [{ fact_id: "rev", label: "Company revenue", value_text: "$1M", value_number: 1e6, unit: "USD", source: "registry", governance: "verified", as_of: null, note: null }], { actor_id: "retrieve.import" });
    expect(steward().valid_through).toBe("2027-06-30");
  });
});
