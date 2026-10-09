import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { Source } from "@/lib/ask/sources";
import { citedSources } from "./sources";

const sources: Record<string, Source> = {
  q1: { kind: "question", label: "Question 4.2", href: "/rfps/r1/drafting?requirement=q1" },
  e1: { kind: "entry", label: "Security overview", detail: "Library", ev: "item:e1" },
  gone: { kind: "missing", label: "Not available to you" },
};
const view = readFileSync("src/components/ask/turn-view.tsx", "utf8");
const footer = readFileSync("src/components/ask/sources.tsx", "utf8");
const answer = readFileSync("src/components/ask/answer.tsx", "utf8");

describe("the sources footer (R7 §2, oversight Q3)", () => {
  it("lists the cited sources the person may see, by their numbers, and counts only those", () => {
    const numbers = new Map([["e1", 2], ["q1", 1], ["gone", 3], ["dropped", 4]]);
    const list = citedSources(numbers, new Set(["q1", "e1", "gone"]), sources);
    expect(list.map((s) => [s.n, s.source.label])).toEqual([[1, "Question 4.2"], [2, "Security overview"]]);
  });

  it("is hidden while a turn streams and when nothing is cited", () => {
    expect(view).toMatch(/if \(turn\.live\) return \[\];/);
    expect(view).toMatch(/\{used\.length > 0 && <Sources list=\{used\} \/>\}/);
  });

  it("presses a source the one way its pill does", () => {
    expect(footer).toMatch(/onClick=\{\(\) => openSource\(source\)\}/);
    expect(answer).toMatch(/onPress=\{opensSomewhere\(source\) \? \(\) => open\(source\) : undefined\}/);
    expect(footer).not.toMatch(/router\.push|target="_blank"|setEv/);
  });
});
