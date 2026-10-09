import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

/**
 * Reads the server actions out of the source tree, by text, and says which gate each one reaches:
 * `acting()`, `writer()`, `superAdmin()`, `operator()` or `reader()`, called in the action itself or in a helper in the same
 * file that the action calls. `action-gates.test.ts` holds the tree to the table in
 * `action-gates.ts`; Ask's parity guard (`lib/actions/parity.test.ts`) reads the same scan. Text, not imports:
 * 45 of the 46 action files import `next/cache` or `next/headers`, so importing them in a test or
 * a build step is a risk the scan avoids.
 */
export type GateKind = "acting" | "writer" | "superAdmin" | "operator" | "reader";

/** The gates an action reaches; `[]` is open. Several when a helper and the action both check. */
export type GateSet = GateKind[];

const GATE = /\b(acting|writer|superAdmin|operator|reader)\s*\(/g;

export function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

/** A file whose first statement is the directive, comments before it allowed. */
export const isServerActionFile = (src: string) => /^(?:\s*(?:\/\/[^\n]*\n|\/\*[\s\S]*?\*\/))*\s*["']use server["']/.test(src);

/** The directive as a statement anywhere else: inside a function body, which Next.js allows and this scan can't read. */
const INLINE_DIRECTIVE = /^\s*["']use server["'];?\s*$/m;

/** An export `functions()` reads. A type export is erased, so a "use server" file may keep one. */
const KNOWN_EXPORT = /^export (?:(?:async )?function \w+|const \w+ = (?:async )?(?:\(|\w+\()|type |interface )/;

/**
 * The exports of a "use server" file in a form the scan can't read: a typed or generic const, a
 * default export, a re-export, a destructured export. Each is a door past the gate table and the
 * parity guard until it is written as one of the forms `functions()` knows, so the tests fail on any.
 */
export function unreadExports(src: string): string[] {
  return src
    .split("\n")
    .filter((line) => /^export\b/.test(line) && !KNOWN_EXPORT.test(line))
    .map((line) => line.trim());
}

/**
 * Top-level functions in a file, by name, with their bodies (up to the next top-level declaration).
 * An action can be `export async function x`, `export const x = async (` or
 * `export const x = serverAction(` (or any wrapper call).
 */
export function functions(src: string): Array<{ name: string; exported: boolean; body: string }> {
  const starts = [...src.matchAll(/^(export )?(?:async )?function (\w+)|^(export )?const (\w+) = (?:async )?(?:\(|\w+\()/gm)];
  return starts.map((m, i) => ({
    name: m[2] ?? m[4],
    exported: Boolean(m[1] ?? m[3]),
    body: src.slice(m.index! + m[0].length, starts[i + 1]?.index ?? src.length),
  }));
}

/**
 * WO-ask step 0a: `export const x = serverAction("name", …)` serves the definition called `name`.
 * The action's gate is that definition's `who`, which `serverAction` checks on the request.
 */
export function servedDefinitions(src: string): Map<string, string> {
  return new Map([...src.matchAll(/^export const (\w+) = serverAction\(\s*"(\w+)"/gm)].map((m) => [m[1], m[2]] as const));
}

/**
 * Each exported function of a "use server" file with the gates it reaches, directly or through
 * local helpers. `definitionGates` says the gate of a served definition (`lib/actions/registry`);
 * the scan is text only, so the caller hands it in.
 */
export function gatesIn(src: string, definitionGates?: (name: string) => GateSet | undefined): Map<string, GateSet> {
  const fns = functions(src);
  const served = servedDefinitions(src);
  const own = new Map(
    fns.map((f) => {
      const defined = served.has(f.name) ? (definitionGates?.(served.get(f.name)!) ?? []) : [];
      return [f.name, new Set([...[...f.body.matchAll(GATE)].map((m) => m[1] as GateKind), ...defined])] as const;
    }),
  );
  // A helper's gates flow to every function that calls it, until nothing changes.
  for (let grew = true; grew; ) {
    grew = false;
    for (const f of fns) {
      const mine = own.get(f.name)!;
      for (const g of fns) {
        if (g === f) continue;
        const theirs = own.get(g.name)!;
        if (theirs.size === 0 || !new RegExp(`\\b${g.name}\\s*\\(`).test(f.body)) continue;
        for (const kind of theirs) {
          if (mine.has(kind)) continue;
          mine.add(kind);
          grew = true;
        }
      }
    }
  }
  return new Map(fns.filter((f) => f.exported).map((f) => [f.name, [...own.get(f.name)!].sort() as GateSet]));
}

const allFiles = (src: string) => sourceFiles(src).map((file) => ({ rel: relative(src, file), text: readFileSync(file, "utf8") }));

/** Every "use server" file under `src`, with its path relative to `src` and its text. */
function actionFiles(src: string): Array<{ rel: string; text: string }> {
  return allFiles(src).filter((f) => isServerActionFile(f.text));
}

/**
 * What the scan can't read under `src`, one line each: an export of an action file in a form
 * `functions()` doesn't know, or a "use server" directive inside a function of another file. The
 * gate test and the parity guard fail while this isn't empty, so the scan fails closed.
 */
export function scanProblems(src: string): string[] {
  const out: string[] = [];
  for (const { rel, text } of allFiles(src)) {
    if (isServerActionFile(text)) for (const line of unreadExports(text)) out.push(`${rel}: ${line} (write it as export async function, or export const x = serverAction(…))`);
    else if (INLINE_DIRECTIVE.test(text)) out.push(`${rel}: "use server" inside a function (move the action to a file that starts with the directive)`);
  }
  return out.sort();
}

const sorted = <T>(out: Record<string, T>) => Object.fromEntries(Object.entries(out).sort(([a], [b]) => a.localeCompare(b)));

/** Every server action under `src`, keyed "app/x/actions.ts name", with its gates. */
export function scanActionGates(src: string, definitionGates?: (name: string) => GateSet | undefined): Record<string, GateSet> {
  const out: Record<string, GateSet> = {};
  for (const { rel, text } of actionFiles(src)) for (const [name, gates] of gatesIn(text, definitionGates)) out[`${rel} ${name}`] = gates;
  return sorted(out);
}

/** Every server action under `src`, keyed as above, with the definition it serves, or null (the parity guard's input). */
export function scanServerActions(src: string): Record<string, string | null> {
  const out: Record<string, string | null> = {};
  for (const { rel, text } of actionFiles(src)) {
    const served = servedDefinitions(text);
    for (const f of functions(text)) if (f.exported) out[`${rel} ${f.name}`] = served.get(f.name) ?? null;
  }
  return sorted(out);
}
