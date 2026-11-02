import { describe, expect, it } from "vitest";
import { PLAIN_RULES, plainWordCounts, readableStrings } from "./plain-words";
import { PLAIN_WORDS_LEFT } from "./plain-words-left";

/** D-305 PR 6: the plain-English audit's words stay out of the app (Connor 10-26: some readers use English as a second language). */
describe("plain words", () => {
  const counts = plainWordCounts();

  it("adds none of the audit's words", () => {
    const more = [...counts]
      .filter(([key, c]) => c.n > (PLAIN_WORDS_LEFT[key] ?? 0))
      .map(([key, c]) => {
        const rule = PLAIN_RULES.find((r) => key.endsWith(`:${r.name}`));
        return `${key.slice(0, key.lastIndexOf(":"))}:${c.lines.join(",")}: “${rule?.name}”, use ${rule?.use}`;
      });
    expect(more).toEqual([]);
  });

  it("lowers plain-words-left.ts when a word is taken out", () => {
    const fewer = Object.entries(PLAIN_WORDS_LEFT)
      .filter(([key, n]) => (counts.get(key)?.n ?? 0) < n)
      .map(([key, n]) => `${key}: ${n} → ${counts.get(key)?.n ?? 0}`);
    expect(fewer).toEqual([]);
  });

  it("reads only what a person reads", () => {
    const code = '// Park it on file\nconst a = "on file";\nconst b = <p>Kept on file</p>;\nconst c = `${n} can’t ship`;\nconst d = "on-file";\nconst e = `it\'s ${state}`;';
    expect(readableStrings(code, true).map((s) => s.text)).toEqual(["on file", "Kept on file", " can’t ship", "it's "]);
    const rule = (name: string) => PLAIN_RULES.find((r) => r.name === name)!.pattern;
    expect(rule("disposition").test('"Content-Disposition"')).toBe(false);
    expect(rule("disposition").test("Disposition (Won / Lost)")).toBe(false);
    expect(rule("disposition").test("Record a disposition")).toBe(true);
    expect(rule("hold up").test("holds up to 40 answers")).toBe(false);
    expect(rule("can't").test("can&apos;t")).toBe(true);
    expect(rule("can't").test("RFP Requirement - TSI Can't Meet")).toBe(false);
    expect(rule("contraction").test("It doesn’t say")).toBe(true);
    expect(rule("contraction").test("It won't count")).toBe(true);
    expect(rule("contraction").test("It does not say")).toBe(false);
    expect(rule("pick").test("Pick a date.")).toBe(true);
    expect(rule("pick").test("Pick rows")).toBe(false);
  });
});
