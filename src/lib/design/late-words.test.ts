import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

/**
 * D-332: late is said one way ("Late 7 days", `lateWords`). This reads the strings and JSX text of
 * `src` from the TypeScript syntax tree (comments are not read) and fails when one says it another way.
 * Library's recheck cadence ("overdue for a recheck") is its own clock and is not read here, nor are self-check logs.
 */
const ROOT = join(process.cwd(), "src");
const SKIP = [/\.test\.tsx?$/, /selfcheck\.ts$/, /^lib\/insights\/library\.ts$/, /^lib\/library\//, /^components\/library\//, /^components\/insights\/library-view\.tsx$/, /^lib\/ask\/eval\//, /^lib\/portals\//];
const BANNED = /\bOverdue\b|\bPast due\b|\bpast due\b|\bdeadline was\b|\bdays late\b/;
// A stored value ("overdue", "sme_question.overdue") is data; the word inside a sentence is copy.
const bareOverdue = (t: string) => /\s/.test(t.trim()) && /\boverdue\b/.test(t);
// Library's "Review overdue" tile is the recheck clock, not a due date.
const LIBRARY = /\bReview overdue\b/g;

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.tsx?$/.test(name) && !name.endsWith(".d.ts") ? [path] : [];
  });
}

/** Every string and JSX text the file holds, read from its syntax tree so text inside templates and JSX is read too. */
function texts(file: string, text: string): string[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const out: string[] = [];
  const visit = (node: ts.Node) => {
    // Help's search words list what people may type ("overdue"), not what the app says.
    const searchWords = ts.isPropertyAssignment(node.parent ?? node) && (node.parent as ts.PropertyAssignment).name.getText(source) === "words";
    if ((ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) && !searchWords) out.push(node.text.replace(LIBRARY, ""));
    else if (ts.isJsxText(node)) out.push(node.text.replace(LIBRARY, ""));
    ts.forEachChild(node, visit);
  };
  visit(source);
  return out;
}

describe("late words (D-332)", () => {
  it("never says late as Overdue, past due or deadline was", () => {
    const hits = sources(ROOT)
      .map((f) => [relative(ROOT, f), f] as const)
      .filter(([rel]) => !SKIP.some((s) => s.test(rel)))
      .flatMap(([rel, f]) => texts(f, readFileSync(f, "utf8")).filter((t) => BANNED.test(t) || bareOverdue(t)).map((t) => `${rel}: ${t.slice(0, 80)}`));
    expect(hits).toEqual([]);
    // Parsing every file takes longer than the default 5 s on a loaded machine.
  }, 60_000);
});
