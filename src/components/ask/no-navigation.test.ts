import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

/**
 * Audit B4 (oversight's condition): Ask never moves the page without a press. In the panel's own
 * files, `router.push` and `router.replace` are called only inside a press handler: a function
 * passed to a JSX `onClick` or `onPress`, or a local function referenced only there, or the function
 * a hook returns (`useOpenSource`) when every caller of it, in every panel file, calls it from a press.
 * Never in an effect, a render, or a callback the stream calls. The app shell's `replaceState` (#436) is the
 * shell's, not the panel's, and isn't read here.
 */

const DIR = join(process.cwd(), "src/components/ask");
const PRESS = /^on(?:Click|Press)$/;

interface Call {
  file: string;
  line: number;
  call: string;
  pressed: boolean;
}

/** The JSX attribute this node sits in the value of, if any. */
function attributeOf(node: ts.Node): string | null {
  for (let at: ts.Node | undefined = node.parent; at; at = at.parent) {
    if (ts.isJsxAttribute(at)) return at.name.getText();
    if (ts.isJsxElement(at) || ts.isJsxSelfClosingElement(at) || ts.isSourceFile(at)) return null;
  }
  return null;
}

/** The name a function is bound to: `const go = () => …` or `function go() {}`. */
function nameOf(fn: ts.Node): string | null {
  if (ts.isFunctionDeclaration(fn) && fn.name) return fn.name.text;
  if ((ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) && ts.isVariableDeclaration(fn.parent) && ts.isIdentifier(fn.parent.name)) return fn.parent.name.text;
  return null;
}

/** The hook a function is the returned value of: `function useX() { …; return (…) => {…}; }`. */
function hookOf(fn: ts.Node): string | null {
  if (!ts.isReturnStatement(fn.parent)) return null;
  for (let at: ts.Node | undefined = fn.parent.parent; at; at = at.parent) if (ts.isFunctionDeclaration(at)) return at.name && /^use[A-Z]/.test(at.name.text) ? at.name.text : null;
  return null;
}

/** Every use of what a hook returns, across the panel's files: each name bound to `useX()`, wherever it's read. */
function hookUses(hook: string): ts.Identifier[] {
  const out: ts.Identifier[] = [];
  for (const file of readdirSync(DIR).filter((f) => /\.tsx?$/.test(f) && !f.endsWith(".test.ts"))) {
    const source = ts.createSourceFile(file, readFileSync(join(DIR, file), "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const bound = new Set<string>();
    const find = (n: ts.Node) => {
      if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer && ts.isCallExpression(n.initializer) && n.initializer.expression.getText() === hook) bound.add(n.name.text);
      ts.forEachChild(n, find);
    };
    find(source);
    const walk = (n: ts.Node) => {
      if (ts.isIdentifier(n) && bound.has(n.text) && !(ts.isVariableDeclaration(n.parent) && n.parent.name === n)) out.push(n);
      ts.forEachChild(n, walk);
    };
    walk(source);
  }
  return out;
}

function routerCalls(file: string): Call[] {
  const text = readFileSync(join(DIR, file), "utf8");
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const references = (name: string): ts.Identifier[] => {
    const out: ts.Identifier[] = [];
    const walk = (n: ts.Node) => {
      if (ts.isIdentifier(n) && n.text === name && !(ts.isVariableDeclaration(n.parent) && n.parent.name === n) && !(ts.isFunctionDeclaration(n.parent) && n.parent.name === n)) out.push(n);
      ts.forEachChild(n, walk);
    };
    walk(source);
    return out;
  };
  const calls: Call[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && /^(push|replace)$/.test(node.expression.name.text) && /\brouter$/.test(node.expression.expression.getText())) {
      let fn: ts.Node | undefined = node.parent;
      while (fn && !ts.isArrowFunction(fn) && !ts.isFunctionExpression(fn) && !ts.isFunctionDeclaration(fn)) fn = fn.parent;
      const inline = fn ? attributeOf(fn) : null;
      const name = fn ? nameOf(fn) : null;
      const hook = fn ? hookOf(fn) : null;
      const refs = hook ? hookUses(hook) : name ? references(name) : [];
      const pressed = !!fn && (inline ? PRESS.test(inline) : refs.length > 0 && refs.every((r) => PRESS.test(attributeOf(r) ?? "")));
      calls.push({ file, line: source.getLineAndCharacterOfPosition(node.getStart()).line + 1, call: node.getText().slice(0, 60), pressed });
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return calls;
}

describe("Ask's panel moves the page only from a press (audit B4)", () => {
  const files = readdirSync(DIR).filter((f) => /\.tsx?$/.test(f) && !f.endsWith(".test.ts"));
  const calls = files.flatMap(routerCalls);

  it("calls router.push or router.replace only inside an onClick or onPress", () => {
    expect(calls.filter((c) => !c.pressed)).toEqual([]);
  });

  it("sees every caller of a hook that moves the page: each file using useOpenSource is a panel file it reads", () => {
    const users = (readdirSync(join(process.cwd(), "src"), { recursive: true }) as string[])
      .filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f))
      .filter((f) => readFileSync(join(process.cwd(), "src", f), "utf8").includes("useOpenSource"))
      .map((f) => f.split("\\").join("/"));
    expect(users.length).toBeGreaterThan(0);
    expect(users.filter((f) => !/^components\/ask\/[^/]+$/.test(f))).toEqual([]);
  });

  it("finds the calls it guards, so the rule isn't passing on nothing", () => {
    expect(calls.map((c) => c.file)).toContain("answer.tsx");
    expect(files).toContain("ask-panel.tsx");
  });

  it("tells a press from an effect", () => {
    const pressed = (code: string) => {
      const source = ts.createSourceFile("x.tsx", code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
      let found: boolean | null = null;
      const visit = (n: ts.Node) => {
        if (ts.isCallExpression(n) && n.expression.getText() === "router.push") {
          let fn: ts.Node | undefined = n.parent;
          while (fn && !ts.isArrowFunction(fn)) fn = fn.parent;
          found = !!fn && PRESS.test(attributeOf(fn) ?? "");
        }
        ts.forEachChild(n, visit);
      };
      visit(source);
      return found;
    };
    expect(pressed(`const a = <button onClick={() => router.push("/x")} />;`)).toBe(true);
    expect(pressed(`useEffect(() => router.push("/x"), []);`)).toBe(false);
  });
});
