import { describe, expect, it } from "vitest";
import { cleanupReason, listFlag, REASON_MAX } from "./cleanup-reason";

const titles: Record<string, string> = {
  a: "General - What certifications does TSI hold?",
  b: "TSI CANADA - Describe your call recording.",
};
const titleOf = (id: string) => titles[id];

describe("cleanupReason", () => {
  it("says what the facts check found, in the reviewer's words", () => {
    const m = { facts_check: { flags: [{ kind: "d3_certification", verdict: "amber", claim_text: "We are PCI certified.", detail: "PCI DSS is not on the facts list" }] } };
    expect(cleanupReason("facts", m, titleOf)).toBe("Check this claim: PCI DSS is not on the facts list");
  });

  it("names the other entry of a pair by its question, without the area prefix", () => {
    expect(cleanupReason("conflict", { refine: { conflicts_with: [{ id: "a", probability: 0.8 }] } }, titleOf)).toBe("Gives different facts from “What certifications does TSI hold”");
    expect(cleanupReason("folded", { refine: { duplicate_of: "b" } }, titleOf)).toBe("Says the same as “Describe your call recording”");
    expect(cleanupReason("variant", { family: { main_id: "a", probability: 0.9 } }, titleOf)).toBe("A version of “What certifications does TSI hold”");
  });

  it("has no line when there is nothing to add to the flag's name", () => {
    expect(cleanupReason("out_of_date", {}, titleOf)).toBeNull();
    expect(cleanupReason("one_client", {}, titleOf)).toBeNull();
    // The other entry is gone from the list: no line rather than a blank name.
    expect(cleanupReason("folded", { refine: { duplicate_of: "gone" } }, titleOf)).toBeNull();
  });

  it("words a missing answer and keeps a long finding to one line", () => {
    expect(cleanupReason("no_answer", { refine: { quality: ["pointer_only"] } }, titleOf)).toMatch(/^Only points elsewhere/);
    const long = { facts_check: { flags: [{ kind: "number_check", verdict: "blocked", claim_text: "x", detail: "word ".repeat(80) }] } };
    const line = cleanupReason("facts", long, titleOf)!;
    expect(line.length).toBeLessThanOrEqual(REASON_MAX);
    expect(line.endsWith("…")).toBe(true);
  });
});

describe("listFlag", () => {
  it("takes the list's first flag the entry carries, in Nikki's order", () => {
    expect(listFlag("joanna", ["conflict", "facts"])).toBe("facts");
    expect(listFlag("neil", ["folded", "variant"])).toBe("variant");
    expect(listFlag(null, ["facts"])).toBeNull();
  });
});
