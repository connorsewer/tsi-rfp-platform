import { describe, expect, it } from "vitest";
import { askedLine } from "./requirements-view";
import type { GateExpert } from "@/lib/extract/requirements-view";

// D-455: a gate an expert said is not theirs says so on its row, with who they named.
const e = (name: string, verdict: GateExpert["verdict"], answer: string | null = null): GateExpert => ({ person_id: name, name, status: "answered", due_at: null, answered_at: "2026-11-09T15:00:00.000Z", answer, verdict, via: "row" });

describe("askedLine, not ours", () => {
  it("A meets, then B says not ours: the row gives the meets count and who B named", () => {
    expect(askedLine({ experts: [e("Mike Morris", "meets"), e("Lisa Reese", "not_ours", "Finance, Mark")], redirected: true })).toEqual({ text: "1 of 1 say we meet it · 1 said not ours: Finance, Mark", cannot: true });
  });
  it("only a not ours: the row names the expert", () => {
    expect(askedLine({ experts: [e("Casey Lyons", "not_ours", "Compliance, Lisa")], redirected: true })).toEqual({ text: "Casey Lyons: not ours", cannot: true });
  });
});
