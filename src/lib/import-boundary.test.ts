import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Server code never imports from components. The pure helpers (labels, stages, short names,
 * governance encodings, citations, nav data, shell prefs) live in lib and the component
 * modules re-export them, so a page keeps one import path and lib keeps one direction.
 * ESLint says the same (`no-restricted-imports` in eslint.config.mjs); this guard runs in CI.
 */
function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.tsx?$/.test(name) ? [path] : [];
  });
}

const COMPONENT_IMPORT = /from\s+["'](?:@\/components\/|(?:\.\.\/)+components\/)/;

describe("import boundary", () => {
  const lib = join(process.cwd(), "src", "lib");

  it("lib imports nothing from components", () => {
    const offenders = sources(lib).filter((file) => COMPONENT_IMPORT.test(readFileSync(file, "utf8"))).map((f) => relative(lib, f));
    expect(offenders).toEqual([]);
  });
});
