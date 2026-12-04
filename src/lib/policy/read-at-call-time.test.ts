import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

/**
 * D-090: a super admin approves or changes a policy value on /policy, and `applyPolicyValues` writes it into
 * `policy` in place. A `.value` read when a module loads keeps the value from before, so every read happens when
 * the code runs: inside a function, never at module scope.
 */

/** Each `policy.….value` read in this code that runs when the module loads, as "line: expression". */
function moduleScopeReads(code: string, tsx = false): string[] {
  const sf = ts.createSourceFile("x", code, ts.ScriptTarget.Latest, true, tsx ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const out: string[] = [];
  const visit = (node: ts.Node, deferred: boolean) => {
    const later = deferred || ts.isFunctionLike(node) || ts.isClassLike(node);
    if (!later && ts.isPropertyAccessExpression(node) && node.name.text === "value") {
      let root: ts.Expression = node.expression;
      while (ts.isPropertyAccessExpression(root) || ts.isElementAccessExpression(root) || ts.isNonNullExpression(root)) root = root.expression;
      if (ts.isIdentifier(root) && root.text === "policy" && node.expression !== root) out.push(`${sf.getLineAndCharacterOfPosition(node.getStart()).line + 1}: ${node.getText()}`);
    }
    node.forEachChild((child) => visit(child, later));
  };
  visit(sf, false);
  return out;
}

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.tsx?$/.test(name) && !/\.(?:test|spec)\.tsx?$/.test(name) && !name.endsWith(".d.ts") ? [path] : [];
  });
}

describe("policy values are read when the code runs (D-090)", () => {
  it("finds a read at module scope, and leaves reads inside functions, methods and arrows alone", () => {
    const code = [
      'import { policy } from "@/config/policy";',
      "const LIMIT = policy.spend.daily_cap.value;",
      "export const rows = [policy.retention.days.value];",
      "export function cap() { return policy.spend.daily_cap.value; }",
      "export const later = () => policy.spend.daily_cap.value;",
      "class Box { size() { return policy.spend.daily_cap.value; } }",
      "const entry = policy.spend.daily_cap;",
    ].join("\n");
    expect(moduleScopeReads(code)).toEqual(["2: policy.spend.daily_cap.value", "3: policy.retention.days.value"]);
  });

  it("holds for every file under src", () => {
    const root = process.cwd();
    const found = sources(join(root, "src")).flatMap((path) => moduleScopeReads(readFileSync(path, "utf8"), path.endsWith(".tsx")).map((hit) => `${relative(root, path)}:${hit}`));
    expect(found, "read the value inside the function that uses it").toEqual([]);
  });
});
