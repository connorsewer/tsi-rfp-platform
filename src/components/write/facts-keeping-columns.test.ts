import { describe, expect, it } from "vitest";
import type { RegistryRow } from "@/lib/facts/registry-list";
import type { Stewardship } from "@/lib/facts/stewardship";
import { keepingLine, keepingNorms, usualOwner } from "./facts-registry";

const steward = (s: Partial<Stewardship> = {}): Stewardship => ({
  fact_id: "f",
  writer: null,
  owner: null,
  backup: null,
  review_every_days: 365,
  checked_at: null,
  checked_by: null,
  due_at: null,
  state: "unowned",
  ...s,
});
const row = (s: Partial<Stewardship> = {}) => ({ steward: steward(s) }) as unknown as RegistryRow;
const ZONE = "America/Chicago";

describe("L-34: a keeping column whose rows all hold one value is said once over the rows", () => {
  it("drops all three columns when no fact has an owner or a check, and says so once", () => {
    const rows = [row(), row(), row()];
    const same = keepingNorms(rows);
    expect(same).toEqual({ owner: true, checked: true, next: true });
    expect(keepingLine(rows, same, ZONE)).toBe("No fact has an expert yet, no fact is checked yet, every fact is checked every year. Open a fact to change this.");
  });

  it("draws a column again once one row differs", () => {
    const rows = [row(), row({ owner: { person_id: "p1", name: "Joana" } }), row()];
    const same = keepingNorms(rows);
    expect(same.owner).toBe(false);
    expect(keepingLine(rows, same, ZONE)).toBe("No fact is checked yet, every fact is checked every year. Open a fact to change this.");
  });

  it("says nothing when every column differs", () => {
    const rows = [row({ owner: { person_id: "p1", name: "Joana" }, checked_at: "2026-11-01T12:00:00.000Z", review_every_days: 90 }), row()];
    const same = keepingNorms(rows);
    expect(keepingLine(rows, same, ZONE)).toBeNull();
  });
});

describe("L-34 on a phone row: the usual owner is said once, and a row names its owner only where it differs", () => {
  const joana = { person_id: "p1", name: "Joana" };
  it("is no owner when most facts have none", () => {
    expect(usualOwner([row(), row({ owner: joana }), row()])).toBeNull();
  });
  it("is the person most facts are kept by", () => {
    expect(usualOwner([row({ owner: joana }), row({ owner: joana }), row()])).toEqual(joana);
  });
  it("is undefined when no owner holds a majority, so every row names its own", () => {
    expect(usualOwner([row({ owner: joana }), row()])).toBeUndefined();
  });
});
