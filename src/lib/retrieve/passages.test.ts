import { describe, expect, it } from "vitest";
import { PASSAGE_CHARS, entryPassages, relevantSlice, splitPassages } from "./passages";

const para = (topic: string, n: number) => Array.from({ length: n }, (_, i) => `The ${topic} programme covers item ${i + 1} in full detail for every client site we serve.`).join(" ");

const DOC = [
  "Overview",
  para("general", 12),
  "Data backup and recovery",
  para("backup", 12),
  "## Incident response",
  para("incident", 12),
  "Pricing:",
  para("pricing", 12),
].join("\n");

describe("passages (D-084)", () => {
  it("cuts a long entry at its headings, each passage under its heading and within size", () => {
    const ps = splitPassages(DOC);
    expect(ps.length).toBeGreaterThanOrEqual(4);
    expect(ps.map((p) => p.heading)).toEqual(expect.arrayContaining(["Overview", "Data backup and recovery", "Incident response", "Pricing"]));
    for (const p of ps) {
      expect(p.text.length).toBeLessThanOrEqual(PASSAGE_CHARS);
      expect(DOC.slice(p.start, p.end).trim()).toBe(p.text);
    }
    const backup = ps.find((p) => p.heading === "Data backup and recovery")!;
    expect(backup.titled).toBe(true);
    expect(backup.text).toContain("backup programme");
  });

  it("leaves short entries whole and uncut", () => {
    expect(entryPassages("A short answer.")).toEqual([]);
    expect(splitPassages("A short answer.")).toHaveLength(1);
  });

  it("gives the drafter the opening and the passages that match the question, in order", () => {
    const slice = relevantSlice(DOC, "Describe your incident response process", 2_400);
    expect(slice.length).toBeLessThanOrEqual(2_400);
    expect(slice.startsWith("Overview")).toBe(true);
    expect(slice).toContain("incident programme");
    expect(slice).not.toContain("pricing programme");
    expect(slice).toContain("…");
    // Deterministic: the sentence check cuts the same slice.
    expect(relevantSlice(DOC, "Describe your incident response process", 2_400)).toBe(slice);
    // Text that fits is untouched.
    expect(relevantSlice("Short.", "anything", 1_500)).toBe("Short.");
  });
});
