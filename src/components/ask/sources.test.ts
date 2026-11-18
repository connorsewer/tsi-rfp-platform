import { describe, expect, it } from "vitest";
import type { Source } from "@/lib/ask/sources";
import { citedSources } from "./sources";

const sources: Record<string, Source> = {
  q1: { kind: "question", label: "Question 4.2", href: "/rfps/r1/drafting?requirement=q1" },
  e1: { kind: "entry", label: "Security overview", detail: "Library", ev: "item:e1" },
  gone: { kind: "missing", label: "Not available to you" },
};

describe("the sources footer", () => {
  it("lists the cited sources the person may see, by their numbers, and counts only those", () => {
    const numbers = new Map([["e1", 2], ["q1", 1], ["gone", 3], ["dropped", 4]]);
    const list = citedSources(numbers, new Set(["q1", "e1", "gone"]), sources);
    expect(list.map((s) => [s.n, s.source.label])).toEqual([[1, "Question 4.2"], [2, "Security overview"]]);
  });
});
