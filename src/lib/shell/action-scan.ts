import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

/**
 * Reads the server actions out of the source tree, by text, and says which gate each one reaches:
 * `acting()`, `writer()` or `superAdmin()`, called in the action itself or in a helper in the same
 * file that the action calls. `action-gates.test.ts` holds the tree to the table in
 * `action-gates.ts`; Ask's parity guard (WO-ask step 0a) reads the same scan. Text, not imports:
 * 45 of the 46 action files import `next/cache` or `next/headers`, so importing them in a test or
 * a build step is a risk the scan avoids.
 */
export type GateKind = "acting" | "writer" | "superAdmin";

/** The gates an action reaches; `[]` is open. Several when a helper and the action both check. */
export type GateSet = GateKind[];

const GATE = /\b(acting|writer|superAdmin)\s*\(/g;

export function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

export const isServerActionFile = (src: string) => /^\s*["']use server["']/.test(src);

/**
 * Top-level functions in a file, by name, with their bodies (up to the next top-level declaration).
 * An action can be `export async function x`, `export const x = async (` or, once the Ask registry
 * lands, `export const x = serverAction(` (or any wrapper call).
 */
export function functions(src: string): Array<{ name: string; exported: boolean; body: string }> {
  const starts = [...src.matchAll(/^(export )?(?:async )?function (\w+)|^(export )?const (\w+) = (?:async )?(?:\(|\w+\()/gm)];
  return starts.map((m, i) => ({
    name: m[2] ?? m[4],
    exported: Boolean(m[1] ?? m[3]),
    body: src.slice(m.index! + m[0].length, starts[i + 1]?.index ?? src.length),
  }));
}

/** Each exported function of a "use server" file with the gates it reaches, directly or through local helpers. */
export function gatesIn(src: string): Map<string, GateSet> {
  const fns = functions(src);
  const own = new Map(fns.map((f) => [f.name, new Set([...f.body.matchAll(GATE)].map((m) => m[1] as GateKind))] as const));
  // A helper's gates flow to every function that calls it, until nothing changes.
  for (let grew = true; grew; ) {
    grew = false;
    for (const f of fns) {
      const mine = own.get(f.name)!;
      for (const g of fns) {
        if (g === f) continue;
        const theirs = own.get(g.name)!;
        if (theirs.size === 0 || !new RegExp(`\\b${g.name}\\s*\\(`).test(f.body)) continue;
        for (const kind of theirs) if (!mine.has(kind)) (mine.add(kind), (grew = true));
      }
    }
  }
  return new Map(fns.filter((f) => f.exported).map((f) => [f.name, [...own.get(f.name)!].sort() as GateSet]));
}

/** Every server action under `src`, keyed "app/x/actions.ts name", with its gates. */
export function scanActionGates(src: string): Record<string, GateSet> {
  const out: Record<string, GateSet> = {};
  for (const file of sourceFiles(src)) {
    const text = readFileSync(file, "utf8");
    if (!isServerActionFile(text)) continue;
    const rel = relative(src, file);
    for (const [name, gates] of gatesIn(text)) out[`${rel} ${name}`] = gates;
  }
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => a.localeCompare(b)));
}
