import { describe, expect, it } from "vitest";
import type { ActionDef } from "./define";
import { definitions } from "./registry";
import { UNDO_GAPS } from "./undo-gaps";

// D-488: nothing is final until the RFP is sent. Every do or confirm act Undo this turn cannot
// reverse names the act that takes it back, or what left Signet; today's gaps are on a list that may only shrink.

const owes = (d: ActionDef) => d.undo === "none" && (d.class === "do" || d.class === "confirm");

describe("a way back", () => {
  const defs = definitions();
  const byName = new Map(defs.map((d) => [d.name, d] as const));

  it("is named by every act Undo cannot reverse, unless it is on the list of gaps", () => {
    const missing = defs.filter((d) => owes(d) && !d.back && !UNDO_GAPS.includes(d.name)).map((d) => d.name);
    expect(missing).toEqual([]);
  });

  it("takes an act off the list of gaps the moment it has one, and the list names only acts that still owe one", () => {
    const stale = UNDO_GAPS.filter((n) => !byName.has(n) || !owes(byName.get(n)!) || byName.get(n)!.back !== undefined);
    expect(stale).toEqual([]);
    expect(new Set(UNDO_GAPS).size).toBe(UNDO_GAPS.length);
  });

  // Lower this number whenever an act leaves the list; it never goes up.
  it("leaves the list of gaps no longer than it was", () => {
    expect(UNDO_GAPS.length).toBeLessThanOrEqual(129);
  });

  it("is an act a person can run by name, a do or confirm act, open to everyone who may run the act it takes back", () => {
    const bad = defs.flatMap((d) => {
      if (!d.back || !("act" in d.back)) return [];
      const to = byName.get(d.back.act);
      const open = to !== undefined && (to.who === "writer" || d.who === "super_admin");
      return to && open && (to.class === "do" || to.class === "confirm") && !to.toastOnly ? [] : [`${d.name} -> ${d.back.act}`];
    });
    expect(bad).toEqual([]);
  });

  it("says what left Signet in one plain sentence", () => {
    const VOICE = /\b(I|I'm|I'll|me|my|we|our|us|AI|Ask|assistant|agent|bot)\b/;
    const bad = defs.flatMap((d) => {
      if (!d.back || !("outside" in d.back)) return [];
      const w = d.back.outside;
      const ok = w.split(/(?<=[.!?])\s+/).filter(Boolean).length === 1 && /^[A-Z][^]*\.$/.test(w) && w.length <= 160 && !VOICE.test(w) && !/n't\b/.test(w);
      return ok ? [] : [`${d.name}: ${w}`];
    });
    expect(bad).toEqual([]);
  });
});
