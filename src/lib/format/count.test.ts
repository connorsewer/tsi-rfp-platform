import { describe, expect, it } from "vitest";
import { count, countGrouped, countLocale, groupedNumber, plural } from "./count";

describe("plural", () => {
  it("uses the singular for exactly one and the plural for everything else", () => {
    expect(plural(1, "answer")).toBe("answer");
    expect(plural(0, "answer")).toBe("answers");
    expect(plural(2, "answer")).toBe("answers");
    expect(plural(-1, "answer")).toBe("answers");
    expect(plural(1.5, "day")).toBe("days");
  });

  it("takes an irregular plural", () => {
    expect(plural(1, "entry", "entries")).toBe("entry");
    expect(plural(3, "entry", "entries")).toBe("entries");
  });
});

describe("count", () => {
  it("writes the number as is, with the word", () => {
    expect(count(0, "question")).toBe("0 questions");
    expect(count(1, "question")).toBe("1 question");
    expect(count(3, "question")).toBe("3 questions");
    expect(count(12450, "item")).toBe("12450 items");
    expect(count(2, "changed entry", "changed entries")).toBe("2 changed entries");
  });

  it("reads the same as the local helpers it replaced", () => {
    const old = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
    for (const n of [0, 1, 2, 7, 1000, 1.5]) expect(count(n, "file")).toBe(old(n, "file"));
  });
});

describe("countGrouped", () => {
  it("groups the number en-US", () => {
    expect(groupedNumber(12450)).toBe("12,450");
    expect(countGrouped(12450, "item")).toBe("12,450 items");
    expect(countGrouped(1, "item")).toBe("1 item");
    expect(countGrouped(1000, "entry", "entries")).toBe("1,000 entries");
  });
});

describe("countLocale", () => {
  it("groups the number the way the runtime's own locale does", () => {
    expect(countLocale(12450, "record")).toBe(`${(12450).toLocaleString()} records`);
    expect(countLocale(1, "record")).toBe("1 record");
  });
});
