import { describe, expect, it } from "vitest";
import { pairId, parseCsv, readLabeledPairs, readSupported, samplePairs, toLabelCsv, type CandidatePair } from "./judge-labels";

describe("judge label sheet (AI plan 2.3)", () => {
  it("parses CSV with quotes, doubled quotes, commas and newlines inside a cell", () => {
    const rows = parseCsv('﻿a,b,c\r\n1,"two, 2","say ""hi""\nthen go"\n\n3,,\n');
    expect(rows).toEqual([
      ["a", "b", "c"],
      ["1", "two, 2", 'say "hi"\nthen go'],
      ["3", "", ""],
    ]);
  });

  it("reads yes, no and contradicts as a person types them", () => {
    expect(readSupported(" Yes ")).toBe("supports");
    expect(readSupported("n")).toBe("says_nothing");
    expect(readSupported("Contradicts")).toBe("contradicts");
    expect(readSupported("maybe")).toBeNull();
  });

  it("round-trips the sheet the sampler writes, skipping blank labels and naming bad ones", () => {
    const csv = toLabelCsv([
      { id: "p-1", claim: "TSI has 14 offices.", passage: 'TSI operates 14 offices, "coast to coast".', supported: "yes", source: "Offices" },
      { id: "p-2", claim: "We encrypt with AES-256.", passage: "Data at rest uses AES-128.", supported: "contradicts", note: "says AES-128" },
      { id: "p-3", claim: "We were founded in 1959.", passage: "Our offices are in Ohio.", supported: "" },
      { id: "p-4", claim: "A claim.", passage: "A passage.", supported: "perhaps" },
      { id: "p-5", claim: "=1+1 is a formula.", passage: "Cells starting with = are escaped.", supported: "no" },
    ]);
    const read = readLabeledPairs(csv, "judge-labels.csv");
    expect(read.pairs.map((p) => [p.id, p.expected])).toEqual([
      ["p-1", "supports"],
      ["p-2", "contradicts"],
      ["p-5", "says_nothing"],
    ]);
    expect(read.pairs[0].source_passage).toBe('TSI operates 14 offices, "coast to coast".');
    expect(read.pairs[1].origin).toBe("label: says AES-128");
    expect(read.unlabeled).toBe(1);
    expect(read.problems).toEqual(['row 5: supported reads "perhaps"; write yes, no or contradicts']);
  });

  it("reads JSON lines, including the built pairs file", () => {
    const text = [
      JSON.stringify({ claim: "c1", passage: "p1", supported: "no" }),
      JSON.stringify({ id: "s-1", claim: "c2", source_passage: "p2", expected: "supports", origin: "built:x" }),
    ].join("\n");
    const read = readLabeledPairs(text, "pairs.jsonl");
    expect(read.pairs.map((p) => p.expected)).toEqual(["says_nothing", "supports"]);
    expect(read.pairs[0].id).toBe(pairId("c1", "p1"));
  });

  it("refuses a sheet without the columns it needs", () => {
    expect(() => readLabeledPairs("claim,passage\nx,y\n", "x.csv")).toThrow(/no "supported" column/);
  });

  it("samples distinct pairs, deterministically, with at least a third not green", () => {
    const make = (i: number, verdict: CandidatePair["verdict"]): CandidatePair => ({ claim: `claim ${i}`, passage: `passage ${i}`, source: "s", verdict });
    const candidates = [...Array.from({ length: 30 }, (_, i) => make(i, "green")), ...Array.from({ length: 10 }, (_, i) => make(100 + i, i % 2 ? "amber" : "red")), make(0, "green")];
    const a = samplePairs(candidates, 12);
    expect(a).toHaveLength(12);
    expect(new Set(a.map((p) => p.id)).size).toBe(12);
    expect(a.filter((p) => p.verdict !== "green")).toHaveLength(4);
    expect(samplePairs([...candidates].reverse(), 12).map((p) => p.id)).toEqual(a.map((p) => p.id));
    // With few greens the rest comes from the others.
    expect(samplePairs(candidates.slice(28), 12)).toHaveLength(12);
  });
});
