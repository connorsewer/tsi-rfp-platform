import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * The health check's words lint (Connor 10-21: keep the UI from drifting without a person catching it).
 * Each rule is one the review found broken by hand, written down so the next page can't break it again:
 * GLOSSARY and DESIGN.md own the words, and this test is how a pull request learns about them.
 */
function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.tsx$/.test(name) && !/\.test\.tsx$/.test(name) ? [path] : [];
  });
}

/** The text a person can read: comments taken out, so a note about a rule never trips it. A comment keeps its newlines, so line numbers still point at the source. */
export function readable(text: string): string {
  const blank = (c: string) => c.replace(/[^\n]/g, "");
  return text.replace(/\{\/\*[\s\S]*?\*\/\}/g, blank).replace(/\/\*[\s\S]*?\*\//g, blank).replace(/^\s*\/\/.*$/gm, "");
}

const RULES: Array<{ name: string; pattern: RegExp; why: string }> = [
  { name: "find placeholder", pattern: /placeholder="Find(?!…")[^"]*"/, why: "rule 16: a list's find field says “Find…”; what it finds goes in its label" },
  { name: "required marker", pattern: /\(required\)/i, why: "forms mark only optional fields (<Optional />)" },
  { name: "knowledge base", pattern: /knowledge base/i, why: "GLOSSARY: the Library, never a knowledge base or KB" },
  { name: "are you sure", pattern: /are you sure/i, why: "Voice: say what happens, never ask if they're sure" },
  { name: "answers left", pattern: /(?:\b\d[\d,]*|\})\s+(?:not written|without a draft)\b/, why: "GLOSSARY Not drafted: one phrasing, notDrafted()" },
];

/** Settings thread's files, in flight there (10-21); remove once its next PR lands. */
const PENDING = new Set([join("components", "policy", "policy-view.tsx") + ":find placeholder"]);

describe("words", () => {
  const src = join(process.cwd(), "src");
  const files = [...sources(join(src, "components")), ...sources(join(src, "app"))];
  for (const rule of RULES) {
    it(`no ${rule.name} (${rule.why})`, () => {
      const offenders = files.flatMap((file) => {
        const rel = file.slice(src.length + 1);
        if (PENDING.has(`${rel}:${rule.name}`)) return [];
        return readable(readFileSync(file, "utf8"))
          .split("\n")
          .flatMap((line, i) => (rule.pattern.test(line) ? [`${rel}:${i + 1}`] : []));
      });
      expect(offenders).toEqual([]);
    });
  }

  it("reads only what a person reads", () => {
    expect(readable('{/* Never "(required)". */}\n<span>Name</span>')).not.toMatch(/required/);
    expect(RULES[0].pattern.test('placeholder="Find…"')).toBe(false);
    expect(RULES[0].pattern.test('placeholder="Find by name"')).toBe(true);
    expect(RULES[4].pattern.test("82 not written")).toBe(true);
    expect(RULES[4].pattern.test("`${n} without a draft`")).toBe(true);
    expect(RULES[4].pattern.test("a file here, not written words")).toBe(false);
  });

  it("keeps a comment's lines, so an offender's line number is the source's", () => {
    expect(readable("/* one\ntwo */\n{/* three\nfour */}\nfive").split("\n")).toEqual(["", "", "", "", "five"]);
  });
});
