import { describe, expect, it } from "vitest";
import { searchPattern, searchWords, splitMarks } from "./search-words";

const marks = (text: string, q: string) => splitMarks(text, searchPattern(searchWords(q))).filter((_, i) => i % 2 === 1);

describe("search marks", () => {
  it("marks every form of a searched word, whatever its case", () => {
    expect(marks("TSI is certified. Certification is renewed yearly; we certify vendors.", "certified")).toEqual(["certified", "Certification", "certify"]);
  });

  it("marks only at a word's start, never inside another word", () => {
    expect(marks("Disaster recovery and art.", "art")).toEqual(["art"]);
  });

  it("skips joining words and short pieces", () => {
    expect(searchWords("the PCI and a DSS")).toEqual(["pci", "dss"]);
    expect(marks("PCI DSS compliance and the audit", "PCI and audit")).toEqual(["PCI", "audit"]);
  });

  it("leaves text alone with no search", () => {
    expect(splitMarks("Some words", searchPattern(searchWords("")))).toEqual(["Some words"]);
  });

  it("treats the box's punctuation as plain text", () => {
    expect(marks("Our SOC 2 (Type II) report", "soc (type")).toEqual(["SOC", "Type"]);
  });

  it("keeps to the word's own forms", () => {
    expect(marks("Our policy and policies; police reports.", "policy")).toEqual(["policy", "policies"]);
    expect(marks("Pass the test, past results.", "pass")).toEqual(["Pass"]);
  });
});
