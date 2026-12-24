import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

const defined: string[] = [];
vi.mock("@/lib/chain/queue", async (original) => {
  const real = await original<typeof import("@/lib/chain/queue")>();
  return { ...real, defineJobKind: (kind: string, def: Parameters<typeof real.defineJobKind>[1]) => (defined.push(kind), real.defineJobKind(kind, def)) };
});

/** Every module under src/lib that calls defineJobKind, by its import path. */
function definers(dir = path.join(process.cwd(), "src/lib")): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) return definers(full);
    if (!/\.tsx?$/.test(e.name) || /\.test\.tsx?$/.test(e.name)) return [];
    if (!/(?<!function )\bdefineJobKind\(/.test(fs.readFileSync(full, "utf8"))) return [];
    return ["@/" + path.relative(path.join(process.cwd(), "src"), full).replace(/\\/g, "/").replace(/\.tsx?$/, "")];
  });
}

describe("the worker started at boot knows every background kind", () => {
  it("loading kinds.ts defines every kind that any module defines", async () => {
    await import("@/lib/chain/kinds");
    const atBoot = new Set(defined);
    expect(atBoot).toContain("matrix_notes");
    const found = definers();
    expect(found).toContain("@/lib/chain/steps");
    for (const spec of found) await import(/* @vite-ignore */ spec);
    expect(defined.filter((kind) => !atBoot.has(kind))).toEqual([]);
  }, 60_000);
});
