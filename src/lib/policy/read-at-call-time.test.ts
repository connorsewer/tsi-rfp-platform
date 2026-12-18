import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

/**
 * D-090: a super admin approves or changes a policy value on /policy, and `applyPolicyValues` writes it into
 * `policy` in place. A `.value` read when a module loads keeps the value from before, so every read happens when
 * the code runs: inside a function, never at module scope.
 */

/** True when this node's code runs as soon as its class is defined: a static field's initializer or a static block. */
function runsWithClass(node: ts.Node): boolean {
  return ts.isClassStaticBlockDeclaration(node) || (ts.isPropertyDeclaration(node) && !!node.modifiers?.some((m) => m.kind === ts.SyntaxKind.StaticKeyword));
}

/** True when this function is called where it is written, `(() => …)()`, so its body runs with the code around it. */
function calledInPlace(node: ts.Node): boolean {
  let outer = node;
  while (ts.isParenthesizedExpression(outer.parent)) outer = outer.parent;
  return ts.isCallExpression(outer.parent) && outer.parent.expression === outer;
}

/** The identifier at the start of `a.b["c"]!.d`. */
function rootOf(expr: ts.Expression): ts.Expression {
  let root = expr;
  while (ts.isPropertyAccessExpression(root) || ts.isElementAccessExpression(root) || ts.isNonNullExpression(root) || ts.isParenthesizedExpression(root)) root = root.expression;
  return root;
}

/**
 * Each `policy.….value` read in this code that runs when the module loads, as "line: expression". It finds
 * `.value`, `["value"]` and `const { value } = policy.…`, under the name `policy` or any local name it is imported as,
 * at module scope, in a function called in place, and in a class's static fields and static blocks.
 */
function moduleScopeReads(code: string, tsx = false): string[] {
  const sf = ts.createSourceFile("x", code, ts.ScriptTarget.Latest, true, tsx ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const names = new Set(["policy"]);
  for (const stmt of sf.statements) {
    const bindings = ts.isImportDeclaration(stmt) ? stmt.importClause?.namedBindings : undefined;
    if (bindings && ts.isNamedImports(bindings)) for (const el of bindings.elements) if ((el.propertyName ?? el.name).text === "policy") names.add(el.name.text);
  }
  const isPolicy = (expr: ts.Expression) => ts.isIdentifier(expr) && names.has(expr.text);
  /** A path into the policy object, such as `policy.spend.daily_cap`, not the bare object. */
  const fromPolicy = (expr: ts.Expression) => expr !== rootOf(expr) && isPolicy(rootOf(expr));
  const out: string[] = [];
  const hit = (node: ts.Node) => out.push(`${sf.getLineAndCharacterOfPosition(node.getStart()).line + 1}: ${node.getText()}`);
  const visit = (node: ts.Node, deferred: boolean) => {
    const later = deferred || (ts.isFunctionLike(node) && !calledInPlace(node));
    if (!later) {
      if (ts.isPropertyAccessExpression(node) && node.name.text === "value" && fromPolicy(node.expression)) hit(node);
      if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression) && node.argumentExpression.text === "value" && fromPolicy(node.expression)) hit(node);
      if (ts.isVariableDeclaration(node) && ts.isObjectBindingPattern(node.name) && node.initializer && fromPolicy(node.initializer)) {
        if (node.name.elements.some((el) => (el.propertyName ?? el.name).getText() === "value")) hit(node);
      }
    }
    node.forEachChild((child) => visit(child, later || (ts.isClassLike(node) && ts.isClassElement(child) && !runsWithClass(child))));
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
      "class Box { size() { return policy.spend.daily_cap.value; } field = policy.spend.daily_cap.value; }",
      "const entry = policy.spend.daily_cap;",
      "class Fixed { static LIMIT = policy.spend.daily_cap.value; static { void policy.retention.days.value; } }",
      'const quoted = policy.spend.daily_cap["value"];',
      "const { value } = policy.retention.days;",
      "const once = (() => policy.spend.daily_cap.value)();",
      "export const { value: renamed } = policy.spend.daily_cap;",
    ].join("\n");
    expect(moduleScopeReads(code)).toEqual([
      "2: policy.spend.daily_cap.value",
      "3: policy.retention.days.value",
      "8: policy.spend.daily_cap.value",
      "8: policy.retention.days.value",
      '9: policy.spend.daily_cap["value"]',
      "10: { value } = policy.retention.days",
      "11: policy.spend.daily_cap.value",
      "12: { value: renamed } = policy.spend.daily_cap",
    ]);
  });

  it("follows the policy object under the local name it is imported as", () => {
    const code = ['import { policy as P } from "@/config/policy";', "const LIMIT = P.spend.daily_cap.value;"].join("\n");
    expect(moduleScopeReads(code)).toEqual(["2: P.spend.daily_cap.value"]);
  });

  it("holds for every file under src", () => {
    const root = process.cwd();
    const found = sources(join(root, "src")).flatMap((path) => moduleScopeReads(readFileSync(path, "utf8"), path.endsWith(".tsx")).map((hit) => `${relative(root, path)}:${hit}`));
    expect(found, "read the value inside the function that uses it").toEqual([]);
  }, 120_000);
});
