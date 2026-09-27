import { describe, expect, it } from "vitest";
import { domainTagsFor } from "./domains";

describe("domainTagsFor (Jev audit step 5: words, not letters inside words)", () => {
  it("no longer tags a keyword found inside another word", () => {
    expect(domainTagsFor("", "Is your data accurate and kept separate?")).toEqual([]);
    expect(domainTagsFor("", "Describe your capital plan")).toEqual([]);
    expect(domainTagsFor("", "Customer feedback survey")).not.toContain("pricing");
  });

  it("still tags whole words, plurals and the stems the table lists", () => {
    expect(domainTagsFor("", "Fees and rates")).toEqual(["pricing"]);
    expect(domainTagsFor("", "Describe your API")).toEqual(["implementation"]);
    expect(domainTagsFor("", "Describe your recruiting process")).toEqual(["human_resources"]);
    expect(domainTagsFor("", "Will you indemnify the state?")).toEqual(["legal"]);
    expect(domainTagsFor("", "Provide a W-9 form")).toEqual(["attachments_and_certifications"]);
    expect(domainTagsFor("", "Reg F")).toEqual(["compliance"]);
  });

  it("keeps the collection names", () => {
    expect(domainTagsFor("Information Security; Training", "")).toEqual(expect.arrayContaining(["information_security", "training"]));
  });
});
