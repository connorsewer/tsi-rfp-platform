import { describe, expect, it } from "vitest";
import { pressGates, type AskableGate, type GateAskAct } from "./gate-ask";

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
