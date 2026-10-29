import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

/**
 * D-332: late is said one way ("Late 7 days", `lateWords`). This reads the strings and JSX text of
 * `src` with the TypeScript tokenizer (comments are not read) and fails when one says it another way.
 * Library's recheck cadence ("overdue for a recheck") is its own clock and is not read here, nor are self-check logs.
 */
const ROOT = join(process.cwd(), "src");
const SKIP = [/\.test\.tsx?$/, /selfcheck\.ts$/, /^lib\/insights\/library\.ts$/, /^lib\/library\//, /^components\/library\//, /^lib\/ask\/eval\//, /^lib\/portals\//];
const BANNED = /\bOverdue by\b|\bPast due\b|\bpast due\b|\bdays? overdue\b|\bdeadline was\b|\bdays late\b|"Overdue"/;

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.tsx?$/.test(name) && !name.endsWith(".d.ts") ? [path] : [];
  });
}

function texts(file: string, text: string): string[] {
  const scanner = ts.createScanner(ts.ScriptTarget.Latest, true, file.endsWith(".tsx") ? ts.LanguageVariant.JSX : ts.LanguageVariant.Standard, text);
  const out: string[] = [];
  for (let k = scanner.scan(); k !== ts.SyntaxKind.EndOfFileToken; k = scanner.scan()) {
    if (k === ts.SyntaxKind.StringLiteral || k === ts.SyntaxKind.NoSubstitutionTemplateLiteral || k === ts.SyntaxKind.TemplateHead || k === ts.SyntaxKind.JsxText) out.push(scanner.getTokenText());
  }
  return out;
}

describe("late words (D-332)", () => {
  it("never says late as Overdue, past due or deadline was", () => {
    const hits = sources(ROOT)
      .map((f) => [relative(ROOT, f), f] as const)
      .filter(([rel]) => !SKIP.some((s) => s.test(rel)))
      .flatMap(([rel, f]) => texts(f, readFileSync(f, "utf8")).filter((t) => BANNED.test(t)).map((t) => `${rel}: ${t.slice(0, 80)}`));
    expect(hits).toEqual([]);
  });
});
