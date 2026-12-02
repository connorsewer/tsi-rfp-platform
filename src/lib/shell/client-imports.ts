import { isBuiltin } from "node:module";
import { posix } from "node:path";
import ts from "typescript";

/**
 * D-588. A file marked "use client" goes to the browser with everything it imports, all the way down. When
 * that chain reaches server code (the database, node:fs, next/headers, server-only), the Next build
 * fails, and only the build sees it: typecheck, lint and the unit tests all pass. This walks the same chain
 * from every client file in seconds, so `npm run check:push` (through its guard test) finds it before CI.
 *
 * What the walk follows matches what the bundler keeps: value imports, `export ... from`, side-effect
 * imports and `import()`. A type-only import is erased, so it is not followed. A "use server" file is a
 * server action: the browser gets a reference to it, not its code, so the walk stops there. Packages in
 * node_modules are not walked: the database and the file system are reached through src/ files that import
 * node:fs, node:crypto and the like, and those are what the walk finds.
 */

export interface ClientImportBreak {
  /** The client file the chain starts from, then each file it passes through, as repo paths. */
  chain: string[];
  /** What the last file imports that the browser cannot have. */
  imports: string;
}

/** The repo's files, read by repo path ("src/lib/a.ts"). Returns undefined for a path that is not a file. */
export type ReadFile = (repoPath: string) => string | undefined;

const EXTENSIONS = [".ts", ".tsx", ".js", ".mjs", "/index.ts", "/index.tsx", "/index.js"];

function directive(file: ts.SourceFile): string | undefined {
  for (const statement of file.statements) {
    if (!ts.isExpressionStatement(statement) || !ts.isStringLiteral(statement.expression)) return undefined;
    const text = statement.expression.text;
    if (text === "use client" || text === "use server") return text;
  }
  return undefined;
}

function erased(clause: ts.ImportClause | undefined): boolean {
  if (!clause) return false; // import "x": kept for its side effects
  if (clause.isTypeOnly) return true;
  if (clause.name) return false;
  const bindings = clause.namedBindings;
  return !!bindings && ts.isNamedImports(bindings) && bindings.elements.length > 0 && bindings.elements.every((e) => e.isTypeOnly);
}

/** The module names a file imports in a way the bundler keeps. */
function keptImports(file: ts.SourceFile): string[] {
  const out: string[] = [];
  for (const statement of file.statements) {
    if (ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier) && !erased(statement.importClause)) out.push(statement.moduleSpecifier.text);
    if (ts.isExportDeclaration(statement) && statement.moduleSpecifier && ts.isStringLiteral(statement.moduleSpecifier) && !statement.isTypeOnly) out.push(statement.moduleSpecifier.text);
  }
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword && node.arguments[0] && ts.isStringLiteralLike(node.arguments[0])) out.push(node.arguments[0].text);
    node.forEachChild(visit);
  };
  visit(file);
  return out;
}

function resolveLocal(from: string, specifier: string, read: ReadFile): string | undefined {
  const base = specifier.startsWith("@/") ? posix.join("src", specifier.slice(2)) : specifier.startsWith(".") ? posix.join(posix.dirname(from), specifier) : undefined;
  if (base === undefined) return undefined;
  for (const candidate of [base, ...EXTENSIONS.map((ext) => base + ext)]) {
    if (/\.(tsx?|m?js)$/.test(candidate) && read(candidate) !== undefined) return candidate;
  }
  return undefined;
}

/** Packages that only run on the server: the build refuses them in a browser bundle. */
const SERVER_PACKAGES = new Set(["server-only", "next/headers", "better-sqlite3", "drizzle-orm/better-sqlite3"]);

/** What the browser cannot have: any Node module (with or without "node:") and a server-only package. */
function serverOnly(specifier: string): string | undefined {
  return SERVER_PACKAGES.has(specifier) || isBuiltin(specifier) ? specifier : undefined;
}

/**
 * Every client file whose import chain reaches server code, with the shortest such chain each. `clientFiles`
 * are repo paths; each one counts only if it starts with "use client".
 */
export function clientImportBreaks(clientFiles: string[], read: ReadFile): ClientImportBreak[] {
  // One pass over every file the client files reach: what each imports locally, and what it imports that the
  // browser cannot have. A "use server" file passes nothing on.
  const local = new Map<string, string[]>();
  const offends = new Map<string, string>();
  const starts: string[] = [];
  const queue: string[] = [];
  for (const path of [...clientFiles].sort()) {
    if (directive(parse(path, read)) === "use client") {
      starts.push(path);
      if (!local.has(path)) {
        local.set(path, []);
        queue.push(path);
      }
    }
  }
  while (queue.length > 0) {
    const path = queue.shift()!;
    const file = parse(path, read);
    if (directive(file) === "use server") continue;
    const next: string[] = [];
    for (const specifier of keptImports(file)) {
      const bad = serverOnly(specifier);
      if (bad) {
        if (!offends.has(path)) offends.set(path, bad);
        continue;
      }
      const target = resolveLocal(path, specifier, read);
      if (!target) continue;
      next.push(target);
      if (!local.has(target)) {
        local.set(target, []);
        queue.push(target);
      }
    }
    local.set(path, next);
  }

  // Backwards from every file that imports server code, breadth first, so each file learns the next step of
  // its shortest way there.
  const importedBy = new Map<string, string[]>();
  for (const [from, targets] of local) for (const to of targets) importedBy.set(to, [...(importedBy.get(to) ?? []), from]);
  const towards = new Map<string, string | null>([...offends.keys()].map((path) => [path, null]));
  const back = [...offends.keys()];
  while (back.length > 0) {
    const path = back.shift()!;
    for (const from of importedBy.get(path) ?? []) {
      if (towards.has(from)) continue;
      towards.set(from, path);
      back.push(from);
    }
  }

  return starts
    .filter((start) => towards.has(start))
    .map((start) => {
      const chain = [start];
      for (let at = towards.get(start); at; at = towards.get(at)) chain.push(at);
      return { chain, imports: offends.get(chain.at(-1)!)! };
    });
}

const parsed = new WeakMap<ReadFile, Map<string, ts.SourceFile>>();

function parse(path: string, read: ReadFile): ts.SourceFile {
  let files = parsed.get(read);
  if (!files) parsed.set(read, (files = new Map()));
  let file = files.get(path);
  if (!file) {
    file = ts.createSourceFile(path, read(path) ?? "", ts.ScriptTarget.Latest, false, path.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    files.set(path, file);
  }
  return file;
}
