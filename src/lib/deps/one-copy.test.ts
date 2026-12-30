import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// Packages that break the app when npm installs two copies: objects made by one copy are refused by the
// other (React's hooks, the editor's nodes, a canvas path pdf.js draws). An update that moves one
// package without its partner does that, and types and lint can still pass.
const ONE_COPY = [/^react$/, /^react-dom$/, /^@napi-rs\/canvas$/, /^playwright-core$/, /^@tiptap\/(core|pm)$/, /^prosemirror-/, /^@ai-sdk\/provider(-utils)?$/];

describe("packages that must be installed once", () => {
  it("have one copy each in the lockfile", () => {
    const lock = JSON.parse(fs.readFileSync(path.join(process.cwd(), "package-lock.json"), "utf8")) as { packages: Record<string, { version?: string }> };
    const copies = new Map<string, string[]>();
    for (const [key, p] of Object.entries(lock.packages)) {
      const name = key.split("node_modules/").at(-1)!;
      if (ONE_COPY.some((re) => re.test(name))) copies.set(name, [...(copies.get(name) ?? []), `${key} ${p.version}`]);
    }
    for (const re of ONE_COPY) expect([...copies.keys()].some((n) => re.test(n)), `nothing matches ${re}`).toBe(true);
    expect([...copies.values()].filter((c) => c.length > 1)).toEqual([]);
  });
});
