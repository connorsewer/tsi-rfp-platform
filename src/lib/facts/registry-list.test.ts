import { describe, expect, it } from "vitest";
import { cycleOptions, filterFacts, NO_OWNER, ownerOptions, sortFacts, type RegistryRow } from "./registry-list";
import type { Stewardship } from "./stewardship";

const row = (id: string, s: Partial<Stewardship>, extra: Partial<RegistryRow> = {}): RegistryRow =>
  ({
    fact_id: id,
    label: id,
    value_text: "1",
    unit: null,
    source: "registry",
    governance: "verified",
    note: null,
    pending_sign_off: false,
    supersedes: null,
    superseded_by: null,
    proof: { kind: "verified", label: "Verified" },
    used: [],
    steward: { fact_id: id, owner: null, backup: null, review_every_days: 365, checked_at: null, checked_by: null, due_at: null, state: "unowned", ...s },
    ...extra,
  }) as RegistryRow;

const neil = { person_id: "p-neil", name: "Neil" };
const joana = { person_id: "p-joana", name: "Joana" };
const rows = [
  row("a", { owner: neil, review_every_days: 30, checked_at: "2026-10-01T12:00:00.000Z", due_at: "2026-10-31T12:00:00.000Z", state: "due" }),
  row("b", { owner: joana, checked_at: "2026-01-05T12:00:00.000Z", due_at: "2027-01-05T12:00:00.000Z", state: "current" }),
  row("c", {}),
  row("d", { owner: neil }, { superseded_by: { fact_id: "a", value_text: "2" } }),
];
const ids = (rs: RegistryRow[]) => rs.map((r) => r.fact_id);

describe("the facts list (D-534)", () => {
  it("filters by owner, by no owner and by cycle, leaving a replaced row to the row that replaced it", () => {
    expect(ids(filterFacts(rows, { owner: "p-neil" }))).toEqual(["a"]);
    expect(ids(filterFacts(rows, { owner: NO_OWNER }))).toEqual(["c"]);
    expect(ids(filterFacts(rows, { cycle: "365" }))).toEqual(["b", "c"]);
    expect(ids(filterFacts(rows, { q: "B" }))).toEqual(["b"]);
  });

  it("sorts by next check and last checked with never-checked first, by owner with no owner after, and keeps the registry's order otherwise", () => {
    expect(ids(sortFacts(rows, "fact"))).toEqual(["a", "b", "c", "d"]);
    expect(ids(sortFacts(rows, "next"))).toEqual(["c", "a", "b", "d"]);
    expect(ids(sortFacts(rows, "checked"))).toEqual(["c", "b", "a", "d"]);
    expect(ids(sortFacts(rows, "owner"))).toEqual(["b", "a", "c", "d"]);
  });

  it("offers the owners and cycles in use", () => {
    expect(ownerOptions(rows)).toEqual([
      { id: "p-joana", name: "Joana" },
      { id: "p-neil", name: "Neil" },
      { id: NO_OWNER, name: "No owner" },
    ]);
    expect(cycleOptions(rows)).toEqual(["30", "365"]);
  });
});
