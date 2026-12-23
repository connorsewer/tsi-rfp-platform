import { describe, expect, it } from "vitest";
import { findQuote, quoteKey } from "./anchor";

const ID = "0f8fad5b-d9cb-469f-a165-70867728950e";

describe("findQuote", () => {
  it("finds the words where they are, as they stand now", () => {
    const text = "TSI destroys it within 30 days of written instruction, using NIST methods.";
    const found = findQuote(text, "within 30 days of written instruction")!;
    expect(text.slice(found.start, found.end)).toBe("within 30 days of written instruction");
    expect(found.words).toBe("within 30 days of written instruction");
  });

  it("still finds words a Word trip curled, dashed or spaced differently", () => {
    const text = "We call it the “24/7 desk” — staffed around the clock.";
    expect(findQuote(text, '"24/7 desk" - staffed')?.words).toBe("“24/7 desk” — staffed");
    expect(findQuote("one   two\nthree", "one two three")?.words).toBe("one   two\nthree");
  });

  it("reads past a citation marker and rich-text marks inside the words", () => {
    const text = `Backups are **encrypted** at rest [${ID}] and in transit.`;
    expect(findQuote(text, "encrypted at rest and in transit")?.start).toBe(text.indexOf("**encrypted") + 2);
    expect(findQuote("Seen in [S1] the copy.", "Seen in the copy")).not.toBeNull();
    // D-653: a word style's marks read as nothing too.
    const blue = "Costs fell by [[run:dark-blue]]40 percent[[/run]] in a year.";
    expect(findQuote(blue, "fell by 40 percent in a year")?.start).toBe(blue.indexOf("fell"));
  });

  it("takes the hit nearest where the words began when they appear twice", () => {
    const text = "30 days here. And 30 days there.";
    expect(findQuote(text, "30 days", 15)?.start).toBe(18);
    expect(findQuote(text, "30 days")?.start).toBe(0);
  });

  it("says when the words are gone", () => {
    expect(findQuote("within 15 days", "within 30 days")).toBeNull();
    expect(findQuote("anything", " ")).toBeNull();
  });

  it("folds case and spacing in the key", () => {
    expect(quoteKey("  Within  30 Days ")).toBe("within 30 days");
  });
});
