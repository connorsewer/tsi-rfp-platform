import { describe, expect, it } from "vitest";
import { groupGates, pressGates, type AskableGate, type GateAskAct } from "./gate-ask";

// D-302: one press asks each person picked; one person's gates already out, or refused, never stop the rest.

const gate = (id: string, out: string[] = []): AskableGate => ({ id, name: id, expert: null, out });
const names: Record<string, string> = { dana: "Dana Reyes", lee: "Lee Park" };
const nameOf = (id: string) => names[id] ?? "them";

function asker(refuse: string[] = []) {
  const calls: Array<{ to: string; ids: string }> = [];
  const ask: GateAskAct = async (_rfp, fd) => {
    const to = String(fd.get("sme_person_id"));
    calls.push({ to, ids: String(fd.get("requirement_ids")) });
    if (refuse.includes(to)) return { ok: false, message: "Nothing to send." };
    return { ok: true, message: `Sent to ${names[to]}.`, packets: [{ path: `/r/${to}`, expires_at: "2026-11-01", reviewer: names[to], gates: 1, emailed_to: null }] };
  };
  return { ask, calls };
}

describe("pressGates", () => {
  it("skips a person whose gates are all already out to them and still asks the next person", async () => {
    const { ask, calls } = asker();
    const r = await pressGates("rfp", new Map([["dana", [gate("4.1", ["dana"])]], ["lee", [gate("4.5")]]]), ask, nameOf);
    expect(calls).toEqual([{ to: "lee", ids: "4.5" }]);
    expect(r.said).toEqual(["Gate 4.1 is already out to Dana Reyes.", "Sent to Lee Park."]);
    expect(r.packets.map((p) => p.reviewer)).toEqual(["Lee Park"]);
    expect(r.refused).toEqual([]);
  });

  it("keeps going after one person's refusal and names the gates that did not go", async () => {
    const { ask, calls } = asker(["dana"]);
    const r = await pressGates("rfp", new Map([["dana", [gate("4.1"), gate("4.2")]], ["lee", [gate("4.5")]]]), ask, nameOf);
    expect(calls.map((c) => c.to)).toEqual(["dana", "lee"]);
    expect(r.refused).toEqual(["Gates 4.1 and 4.2 did not go to Dana Reyes: Nothing to send."]);
    expect(r.packets.map((p) => p.reviewer)).toEqual(["Lee Park"]);
  });
});

// D-455: the person chosen on the row is pre-picked; the subject area's suggestion fills only a row with nobody chosen.
describe("groupGates", () => {
  const casey = { id: "casey", name: "Casey Lyons" };
  const expert = (id: string, area: string) => ({ id, name: id, area });

  it("puts 8 gates chosen for Casey in one group with Casey pre-picked, whatever their subject areas suggest", () => {
    const areas = [expert("legal", "legal"), expert("mark", "finance"), expert("jessica", "security"), expert("dani", "operations")];
    const rows = Array.from({ length: 8 }, (_, i): AskableGate => ({ ...gate(`5.${i + 1}`), expert: areas[i % 4], confirms: casey }));
    const groups = groupGates(rows);
    expect(groups).toHaveLength(1);
    expect(groups[0].to).toBe("casey");
    expect(groups[0].chosen).toEqual(casey);
    expect(groups[0].gates).toHaveLength(8);
  });

  it("uses the suggestion only where nobody was chosen, and leaves a gate with neither last and unpicked", () => {
    const groups = groupGates([
      { ...gate("1"), expert: expert("mark", "finance") },
      { ...gate("2") },
      { ...gate("3"), expert: expert("mark", "finance"), confirms: casey },
    ]);
    expect(groups.map((g) => [g.to, g.gates.map((x) => x.id)])).toEqual([
      ["mark", ["1"]],
      ["casey", ["3"]],
      ["", ["2"]],
    ]);
  });

  it("keeps a chosen person and the same person as a suggestion apart, so each says why", () => {
    const groups = groupGates([{ ...gate("1"), expert: expert("casey", "finance") }, { ...gate("2"), confirms: casey }]);
    expect(groups.map((g) => [g.key, g.to])).toEqual([
      ["expert:casey", "casey"],
      ["chosen:casey", "casey"],
    ]);
  });

  it("falls back to the suggestion when the person chosen on the row is no longer on People", () => {
    const groups = groupGates([{ ...gate("1"), expert: expert("mark", "finance"), confirms: casey }], new Set(["mark"]));
    expect(groups.map((g) => [g.key, g.to])).toEqual([["expert:mark", "mark"]]);
  });
});
