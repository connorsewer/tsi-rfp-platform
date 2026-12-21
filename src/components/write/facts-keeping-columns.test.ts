import { describe, expect, it } from "vitest";
import type { RegistryRow } from "@/lib/facts/registry-list";
import type { Stewardship } from "@/lib/facts/stewardship";
import { keepingLine, keepingNorms } from "./facts-registry";

const steward = (s: Partial<Stewardship> = {}): Stewardship => ({
  fact_id: "f",
  writer: null,
  owner: null,
  backup: null,
  review_every_days: 365,
  valid_through: null,
  checked_at: null,
  checked_by: null,
  due_at: null,
  state: "unowned",
  ...s,
});
const row = (s: Partial<Stewardship> = {}) => ({ steward: steward(s) }) as unknown as RegistryRow;
const ZONE = "America/Chicago";

describe("L-34: a keeping column whose rows all hold one value is said once over the rows", () => {
  it("drops all three columns when no fact has an expert or a check, and says so once", () => {
    const rows = [row(), row(), row()];
    const same = keepingNorms(rows);
    expect(same).toEqual({ owner: true, checked: true, next: true });
    expect(keepingLine(rows, same, ZONE)).toBe("No fact has an expert yet. No fact is checked yet. Each fact is checked every year.");
  });

  it("draws a column again once one row differs", () => {
    const rows = [row(), row({ owner: { person_id: "p1", name: "Joana" } }), row()];
    const same = keepingNorms(rows);
    expect(same.owner).toBe(false);
    expect(keepingLine(rows, same, ZONE)).toBe("No fact is checked yet. Each fact is checked every year.");
  });

  it("says nothing when every column differs", () => {
    const rows = [row({ owner: { person_id: "p1", name: "Joana" }, checked_at: "2026-11-01T12:00:00.000Z", review_every_days: 90 }), row()];
    const same = keepingNorms(rows);
    expect(keepingLine(rows, same, ZONE)).toBeNull();
  });
});

describe("L-34 and D-554: the Expert column comes back the moment experts differ", () => {
  const joana = { person_id: "p1", name: "Joana" };
  it("draws it once one fact gets an expert, and hides it again when that is undone", () => {
    const none = [row(), row(), row()];
    expect(keepingNorms(none).owner).toBe(true);
    // One fact gets an expert: the facts differ, so the column (and each phone row's own Expert line) comes back.
    const one = [row(), row({ owner: joana }), row()];
    expect(keepingNorms(one).owner).toBe(false);
    expect(keepingLine(one, keepingNorms(one), ZONE)).not.toMatch(/expert/i);
    // Undo puts the facts back as they were: one value again, said once over the rows.
    expect(keepingNorms(none).owner).toBe(true);
    expect(keepingLine(none, keepingNorms(none), ZONE)).toMatch(/^No fact has an expert yet\./);
  });

  it("never hides it for the same expert on every fact but the empty ones", () => {
    const rows = [row({ owner: joana }), row({ owner: joana }), row({ owner: joana }), row()];
    expect(keepingNorms(rows).owner).toBe(false);
  });

  it("names the shared expert plainly when every fact has the same one", () => {
    const rows = [row({ owner: joana }), row({ owner: joana })];
    expect(keepingLine(rows, keepingNorms(rows), ZONE)).toMatch(/^Every fact has Joana as expert\./);
  });
});
