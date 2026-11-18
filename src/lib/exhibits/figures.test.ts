import { describe, expect, it } from "vitest";
import { canMove, figureIds, figureLine, figuresAsWords, insertFigure, keepFigures, moveFigure, removeFigure, withoutFigures, wordParagraphs } from "./figures";

const A = "aaaaaaaa-0000-4000-8000-000000000001";
const B = "bbbbbbbb-0000-4000-8000-000000000002";
const text = ["First.", figureLine(A), "Second.", "Third.", figureLine(B)].join("\n\n");

describe("figures in an answer (D-233)", () => {
  it("reads the figures and the words apart", () => {
    expect(figureIds(text)).toEqual([A, B]);
    expect(withoutFigures(text)).toBe("First.\n\nSecond.\n\nThird.");
    expect(wordParagraphs(text)).toEqual(["First.", "Second.", "Third."]);
    expect(withoutFigures("No figures [here].")).toBe("No figures [here].");
    // A citation marker or a figure line inside a paragraph is words, not a figure.
    expect(figureIds(`See [[figure:${A}]] here.`)).toEqual([]);
  });

  it("puts a figure after a paragraph, before them all, or at the end, once per exhibit", () => {
    const words = "One.\n\nTwo.";
    expect(insertFigure(words, A, 1)).toBe(`One.\n\n${figureLine(A)}\n\nTwo.`);
    expect(insertFigure(words, A, 0)).toBe(`${figureLine(A)}\n\nOne.\n\nTwo.`);
    expect(insertFigure(words, A, null)).toBe(`One.\n\nTwo.\n\n${figureLine(A)}`);
    expect(insertFigure(words, A, 9)).toBe(`One.\n\nTwo.\n\n${figureLine(A)}`);
    expect(figureIds(insertFigure(insertFigure(words, A, 1), A, null))).toEqual([A]);
  });

  it("takes one out and moves one past its neighbour", () => {
    expect(removeFigure(text, A)).toBe(["First.", "Second.", "Third.", figureLine(B)].join("\n\n"));
    expect(moveFigure(text, A, "down")).toBe(["First.", "Second.", figureLine(A), "Third.", figureLine(B)].join("\n\n"));
    expect(moveFigure(text, A, "up")).toBe([figureLine(A), "First.", "Second.", "Third.", figureLine(B)].join("\n\n"));
    expect(canMove(text, B, "down")).toBe(false);
    expect(canMove(text, B, "up")).toBe(true);
    expect(moveFigure(text, B, "down")).toBe(text);
  });

  it("keeps each figure after the same paragraph when new words come, or at the end when there are fewer", () => {
    expect(keepFigures(text, "New one.\n\nNew two.\n\nNew three.")).toBe(["New one.", figureLine(A), "New two.", "New three.", figureLine(B)].join("\n\n"));
    expect(keepFigures(text, "Only one.")).toBe(["Only one.", figureLine(A), figureLine(B)].join("\n\n"));
    // Words that already carry figures are left as they are.
    const moved = `${figureLine(B)}\n\nX.`;
    expect(keepFigures(text, moved)).toBe(moved);
    expect(keepFigures("No figures.", "New.")).toBe("New.");
    // D-424: a heading is not a paragraph of words, so a graphic stays after the words, never under a heading.
    expect(keepFigures(["Intro.", figureLine(A), "More."].join("\n\n"), "# Experience\n\nIntro now.\n\n# Results\n\nMore now.")).toBe(
      ["# Experience", "Intro now.", figureLine(A), "# Results", "More now."].join("\n\n"),
    );
  });

  it("reads each figure as words for Ask", () => {
    expect(figuresAsWords(text, (id) => (id === A ? "Org chart.png" : undefined))).toBe(
      ["First.", "[Graphic: Org chart.png]", "Second.", "Third.", "[Graphic: a graphic no longer on this RFP]"].join("\n\n"),
    );
  });
});

describe("a figure joined to a list by one newline", () => {
  it("is still its own block", () => {
    expect(figureIds(`• one\n• two\n${figureLine(A)}`)).toEqual([A]);
    expect(withoutFigures(`• one\n• two\n${figureLine(A)}`)).toBe("• one\n• two");
  });
});
