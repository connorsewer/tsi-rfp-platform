import { posix } from "node:path";
import ts from "typescript";

/**
 * AGENTS.md "Tests guard behavior": a test checks what a person or a caller sees, not the text of the code.
 * These two checks find the kinds the rule names that a machine can see. A test that reads a named source
 * file and matches its words breaks on a rename and passes a regression written another way. A fixed wait
 * in a browser test is a guess about timing: slow when long, a flake when short.
 */

/** Calls that read a file's text. A local function or arrow whose body makes one of these reads files too. */
const READ_CALLS = new Set(["readFileSync", "readFile"]);

/** A part of a path that changes at run time, so the read names no one file. */
const UNNAMED = "\0";

const CODE_FILE = /\.(?:tsx?|mjs|css)$/;

function calleeName(call: ts.CallExpression): string | undefined {
  const callee = call.expression;
  if (ts.isIdentifier(callee)) return callee.text;
  if (ts.isPropertyAccessExpression(callee)) return callee.name.text;
  return undefined;
}

function strings(node: ts.Node): string[] {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return [node.text];
  // `${root}/src/a.tsx` names a file; `app/${page}/page.tsx` names a set of them, so it names none.
  if (ts.isTemplateExpression(node)) return node.head.text === "" && node.templateSpans.length === 1 ? [node.templateSpans[0].literal.text] : [UNNAMED];
  const out: string[] = [];
  node.forEachChild((child) => {
    out.push(...strings(child));
  });
  return out;
}

function makesRead(node: ts.Node): boolean {
  if (ts.isCallExpression(node) && READ_CALLS.has(calleeName(node) ?? "")) return true;
  return node.forEachChild(makesRead) ?? false;
}

/** Names of local helpers (`const src = (p) => readFileSync(...)`, `function read(p) {...}`) that read a file. */
function readerHelpers(file: ts.SourceFile): Set<string> {
  const names = new Set<string>();
  const visit = (node: ts.Node) => {
    if (ts.isFunctionDeclaration(node) && node.name && node.body && makesRead(node.body)) names.add(node.name.text);
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer)) && makesRead(node.initializer.body)) {
      names.add(node.name.text);
    }
    node.forEachChild(visit);
  };
  visit(file);
  return names;
}

/** The repo path a read's quoted parts name, if it is a code file under `src/` that exists. */
function resolve(testFile: string, parts: string[], exists: (repoPath: string) => boolean): string | undefined {
  if (parts.includes(UNNAMED)) return undefined;
  const named = parts.filter((p) => p.trim() !== "");
  const whole = posix.join(...named.map((p) => p.replace(/^\/+/, "")));
  const last = named.at(-1) ?? "";
  for (const candidate of [whole, posix.join("src", whole), posix.join(posix.dirname(testFile), last), posix.join(posix.dirname(testFile), whole)]) {
    const path = posix.normalize(candidate);
    if (CODE_FILE.test(path) && path.startsWith("src/") && path !== testFile && exists(path)) return path;
  }
  return undefined;
}

/**
 * The code files under `src/` that a test reads by name, as sorted repo paths: through `readFileSync` or
 * `readFile`, a local helper that calls one, or a `?raw` import. A file read through a variable (a guard that
 * walks a folder) is not named, so it is not counted. `exists` takes a repo path; the test itself never counts.
 */
export function namedSourceReads(testFile: string, text: string, exists: (repoPath: string) => boolean): string[] {
  const file = ts.createSourceFile(testFile, text, ts.ScriptTarget.Latest, false, testFile.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const readers = new Set([...READ_CALLS, ...readerHelpers(file)]);
  const found = new Set<string>();
  const add = (parts: string[]) => {
    const path = parts.length > 0 ? resolve(testFile, parts, exists) : undefined;
    if (path) found.add(path);
  };
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node) && readers.has(calleeName(node) ?? "")) add(node.arguments.flatMap((arg) => strings(arg)).filter((s) => s !== "utf8" && s !== "utf-8"));
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier) && node.moduleSpecifier.text.endsWith("?raw")) {
      add([node.moduleSpecifier.text.slice(0, -"?raw".length).replace(/^@\//, "src/")]);
    }
    node.forEachChild(visit);
  };
  visit(file);
  return [...found].sort();
}

/** How many fixed waits (`waitForTimeout`) a browser test has. */
export function fixedWaits(text: string): number {
  return [...text.matchAll(/\.waitForTimeout\s*\(/g)].length;
}
