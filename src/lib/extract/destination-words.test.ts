import { describe, expect, it } from "vitest";
import { placeShows, usualPlace } from "./destination-words";

const q = (value: "word" | "spreadsheet" | "portal", from = "suggested") => ({ kind: "question", goes: { value, from } });

describe("usualPlace (D-332 E-21)", () => {
  it("is our Word response when nothing says otherwise", () => {
    expect(usualPlace([])).toBe("word");
    expect(usualPlace([{ kind: "boilerplate", goes: null }])).toBe("word");
  });
  it("is the place most question rows go", () => {
    expect(usualPlace([q("spreadsheet"), q("spreadsheet"), q("word")])).toBe("spreadsheet");
    expect(usualPlace([q("spreadsheet"), q("word"), q("word")])).toBe("word");
  });
  it("keeps our Word response on a tie, and leaves out headings and file questions", () => {
    expect(usualPlace([q("spreadsheet"), q("word")])).toBe("word");
    expect(usualPlace([q("word"), { kind: "heading", goes: { value: "spreadsheet", from: "own" } }, { kind: "question", goes: { value: "spreadsheet", from: "file" } }])).toBe("word");
  });
});

describe("placeShows", () => {
  it("shows only a place other than the usual one, never a file question's", () => {
    expect(placeShows(q("word").goes)).toBe(false);
    expect(placeShows(q("spreadsheet").goes)).toBe(true);
    expect(placeShows(q("spreadsheet").goes, "spreadsheet")).toBe(false);
    expect(placeShows(q("word").goes, "spreadsheet")).toBe(true);
    expect(placeShows({ value: "upload", from: "file" }, "spreadsheet")).toBe(false);
    expect(placeShows(null)).toBe(false);
  });
});
