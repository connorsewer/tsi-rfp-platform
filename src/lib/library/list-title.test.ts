import { describe, expect, it } from "vitest";
import { listTitle } from "./load";

describe("an Entries list title", () => {
  it("stays whole up to the limit", () => {
    const q = "What type of API integrations are available?";
    expect(listTitle(q)).toBe(q);
    expect(listTitle("a".repeat(240))).toBe("a".repeat(240));
  });

  // A cut that ends mid-word with no mark reads as the whole question.
  it("ends a cut title on a word with an ellipsis", () => {
    const t = listTitle(`${"word ".repeat(47)}written authorization`);
    expect(t.endsWith("word…")).toBe(true);
    expect(t.length).toBeLessThanOrEqual(241);
  });
});
