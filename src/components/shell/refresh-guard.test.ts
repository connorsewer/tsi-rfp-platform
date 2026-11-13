import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * A page that re-reads itself on a clock asks the server for a new build before the last one is
 * done whenever the page is slower than the clock, and the builds pile up until every request
 * waits (live, 10 Nov 2026). Timed re-reads go through `useRefreshWhile`, which waits for the last
 * read to land. This fails on any `setInterval` that calls `router.refresh()`.
 */
const ROOT = join(process.cwd(), "src");

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.tsx?$/.test(name) && !/\.(test|spec)\.tsx?$/.test(name) ? [path] : [];
  });
}

describe("timed page re-reads", () => {
  it("never refresh the page on a fixed clock", () => {
    const found = sources(ROOT).flatMap((file) => {
      const text = readFileSync(file, "utf8");
      // An interval whose callback reaches router.refresh() before its delay argument.
      return [...text.matchAll(/setInterval\(/g)].flatMap((m) => {
        const call = text.slice(m.index, m.index + 400);
        const end = call.search(/\},?\s*[\w.]+\)|\),\s*[\w.]+\)/);
        return /router\.refresh\(\)/.test(end > 0 ? call.slice(0, end + 1) : call) ? [relative(ROOT, file)] : [];
      });
    });
    expect(found, "Use useRefreshWhile from components/shell/use-refresh-while instead").toEqual([]);
  });

  // D-467: the same holds for anything a component asks the server for on a timer. An interval
  // starts the next ask whether or not the last one has landed; a timeout set when it lands cannot.
  it("never ask the server on a fixed clock from a component", () => {
    const found = sources(join(ROOT, "components")).flatMap((file) => {
      const text = readFileSync(file, "utf8");
      return [...text.matchAll(/setInterval\(\s*(\w+)?/g)].flatMap((m) => {
        const named = m[1] && new RegExp(`(const|let)\\s+${m[1]}\\s*=\\s*async\\b|async\\s+function\\s+${m[1]}\\b`).test(text);
        const inline = !m[1] && /async|await|fetch\(|Action\(|router\.refresh\(\)/.test(text.slice(m.index, m.index + 400).split(/\},\s*[\w.]+\)/)[0]);
        return named || inline ? [relative(ROOT, file)] : [];
      });
    });
    expect(found, "Set the next ask with setTimeout once the last one lands (see shell-state.tsx)").toEqual([]);
  });
});
