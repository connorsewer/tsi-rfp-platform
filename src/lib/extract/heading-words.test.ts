import { describe, expect, it } from "vitest";
import { headingPathLine, PATH_LINE_MAX } from "./heading-words";

const h = (id: string, label: string | null, text: string) => ({ requirement_id: id, source_label: label, requirement_text: text });

describe("headingPathLine (D-578)", () => {
  it("joins the headings over a row, outermost first, with their numbers", () => {
    const path = [h("a", "7", "Records Kept for the Buyer"), h("b", "7.2", "Notice of Misuse")];
    expect(headingPathLine(path)).toBe("7 Records Kept for the Buyer › 7.2 Notice of Misuse");
  });

  it("leaves off the row itself when the row is a heading, and is null under no heading", () => {
    expect(headingPathLine([h("a", "3", "Scope")], "a")).toBeNull();
    expect(headingPathLine([])).toBeNull();
  });

  it("drops outer headings first when the line is too long, so the nearest stay", () => {
    const long = "word ".repeat(15).trim();
    const path = [1, 2, 3, 4].map((n) => h(`${n}`, `${n}`, `${long} ${n}`));
    const line = headingPathLine(path)!;
    expect(line.length).toBeLessThanOrEqual(PATH_LINE_MAX);
    expect(line.startsWith("… › ")).toBe(true);
    expect(line.endsWith(`${long} 4`)).toBe(true);
  });

  it("clips one very long heading at a word", () => {
    const line = headingPathLine([h("a", null, "Proposals will be evaluated using the following criteria and weights, each scored out of the points shown below by the committee")])!;
    expect(line.length).toBeLessThanOrEqual(80);
    expect(line.endsWith(" ")).toBe(false);
  });
});
