import { describe, expect, it } from "vitest";
import { OPENING_MAX, entryHref, groupByTrust, groupsUnder, openingOf, titleParts, trustGroup } from "./reading";

describe("titleParts", () => {
  it("splits a Responsive area prefix off the question", () => {
    // "General" comes off but isn't shown: it is on most imported titles and says nothing.
    expect(titleParts("General - Debt Collection State Licenses")).toEqual({ prefix: null, question: "Debt Collection State Licenses" });
    expect(titleParts("GENERAL - Business Continuity")).toEqual({ prefix: null, question: "Business Continuity" });
    expect(titleParts("TSI CANADA - Describe, in detail, the extent")).toEqual({ prefix: "TSI Canada", question: "Describe, in detail, the extent" });
    expect(titleParts("Higher Education - The Agency will utilize")).toEqual({ prefix: "Higher Education", question: "The Agency will utilize" });
    expect(titleParts("ARM Describe security and confidentiality")).toEqual({ prefix: "ARM", question: "Describe security and confidentiality" });
  });

  it("leaves a plain question whole", () => {
    expect(titleParts("What is your company address?")).toEqual({ prefix: null, question: "What is your company address?" });
    // A dash inside a sentence is not a prefix.
    expect(titleParts("Describe your approach to data retention - include timelines.")).toEqual({ prefix: null, question: "Describe your approach to data retention - include timelines." });
    expect(titleParts("Section 4.2 - Pricing")).toEqual({ prefix: null, question: "Section 4.2 - Pricing" });
  });
});

describe("openingOf", () => {
  it("folds line breaks and keeps a short answer whole", () => {
    expect(openingOf("Principal Address:  500 Virginia Drive\nSuite 514")).toBe("Principal Address: 500 Virginia Drive Suite 514");
    expect(openingOf("   ")).toBeNull();
    expect(openingOf(null)).toBeNull();
  });

  it("takes the formatting marks and placed graphics off", () => {
    expect(openingOf("**Payment options**\n• Mail\n• Phone\n\n[[figure:ex-1]]\n\n1. Online *portal*")).toBe("Payment options. Mail Phone Online portal");
    // The load reads the first 400 characters, which can end inside a graphic's line.
    expect(openingOf("TSI accepts payments by mail.\n[[figure:ex_12")).toBe("TSI accepts payments by mail.");
    expect(openingOf("[[figure:ex-1]]")).toBeNull();
  });

  it("drops a heading line that repeats the question, and ends any other with a full stop", () => {
    expect(openingOf("Supplier Diversity\nAs required by contract, TSI makes good-faith efforts.", "General - Supplier Diversity")).toBe("As required by contract, TSI makes good-faith efforts.");
    expect(openingOf("Payment Collection and Processing\nTSI accepts payments by mail.", "Please provide a list of payment options")).toBe("Payment Collection and Processing. TSI accepts payments by mail.");
    // A first line that is a sentence, or the whole answer, stays as written.
    expect(openingOf("TSI accepts payments.\nBy mail or phone.", "Payments")).toBe("TSI accepts payments. By mail or phone.");
    expect(openingOf("Supplier Diversity", "Supplier Diversity")).toBe("Supplier Diversity");
    // Words, not letters: "Art" doesn't repeat "parts".
    expect(openingOf("Art\nTSI sources parts locally.", "Describe your parts suppliers")).toBe("Art. TSI sources parts locally.");
  });

  it("cuts a long answer at a word, with an ellipsis", () => {
    const long = "TSI protects client data with layered controls. ".repeat(10);
    const out = openingOf(long)!;
    expect(out.length).toBeLessThanOrEqual(OPENING_MAX + 1);
    expect(out.endsWith("…")).toBe(true);
    expect(out).not.toMatch(/\s…$/);
    expect(long.replace(/\s+/g, " ")).toContain(out.slice(0, -1));
  });
});

describe("groupByTrust", () => {
  it("puts approved first and keeps the sort inside each group", () => {
    const rows = [
      { id: "a", trust: "imported_unreviewed" },
      { id: "b", trust: "approved_trusted" },
      { id: "c", trust: "imported_unreviewed" },
      { id: "d", trust: "approved_with_conditions" },
      { id: "e", trust: "review_needed" },
    ];
    expect(groupByTrust(rows).map((g) => [g.group, g.rows.map((r) => r.id)])).toEqual([
      ["approved", ["b", "d"]],
      ["review", ["e"]],
      ["unreviewed", ["a", "c"]],
    ]);
  });

  it("files every trust state somewhere", () => {
    expect(trustGroup("archived")).toBe("retired");
    expect(trustGroup("opportunity_specific")).toBe("reference");
    expect(trustGroup("something_new")).toBe("unreviewed");
  });
});

describe("groupsUnder", () => {
  it("groups by trust only where the sort isn't about use, and never while searching", () => {
    expect(groupsUnder("priority", false)).toBe(true);
    expect(groupsUnder("title", false)).toBe(true);
    expect(groupsUnder("used", false)).toBe(false);
    expect(groupsUnder("recent", false)).toBe(false);
    expect(groupsUnder("priority", true)).toBe(false);
  });
});

describe("entryHref", () => {
  it("carries the search to the entry page so it marks the words", () => {
    expect(entryHref("abc")).toBe("/content/abc");
    expect(entryHref("abc", ["disaster", "recovery"])).toBe("/content/abc?q=disaster%20recovery");
    expect(entryHref("abc", [], { list: "neil", at: 2 })).toBe("/content/abc?list=neil&at=2");
    expect(entryHref("abc", ["pci"], { list: "joanna", at: 0, sort: "title" })).toBe("/content/abc?q=pci&list=joanna&at=0&sort=title");
    expect(entryHref("abc", [], { list: "neil", at: 1, sort: "title", grouped: true })).toBe("/content/abc?list=neil&at=1&sort=title&g=1");
    expect(entryHref("abc", [], { list: "neil", at: 1, next: "def" })).toBe("/content/abc?list=neil&at=1&n=def");
  });
});
