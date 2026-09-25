import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { metadataOnContract, RETRIEVAL_METADATA_PATHS, RETRIEVAL_METADATA_ROOTS } from "./metadata-contract";

/** Every .ts/.tsx file under src, tests aside. */
function sources(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    const p = path.join(dir, d.name);
    if (d.isDirectory()) return sources(p);
    return /\.tsx?$/.test(d.name) && !/\.test\.tsx?$/.test(d.name) ? [p] : [];
  });
}

describe("retrieval metadata contract (audit R3)", () => {
  it("every JSON-path read of a retrieval key uses a listed path, so a typo can't turn a filter off", () => {
    const listed = new Set<string>(RETRIEVAL_METADATA_PATHS);
    const roots = RETRIEVAL_METADATA_ROOTS.join("|");
    const read = new RegExp(`'(\\$\\.(?:${roots})\\b[a-z_.]*)'`, "g");
    const unlisted: string[] = [];
    for (const file of sources(path.join(process.cwd(), "src"))) {
      for (const m of fs.readFileSync(file, "utf8").matchAll(read)) if (!listed.has(m[1])) unlisted.push(`${path.relative(process.cwd(), file)}: ${m[1]}`);
    }
    expect(unlisted).toEqual([]);
  });

  it("accepts the shapes the passes write and rejects ones that would disable a filter", () => {
    expect(metadataOnContract({})).toBe(true);
    expect(metadataOnContract(null)).toBe(true);
    expect(metadataOnContract({ refine: { content_hash: "h", at: "t", quality: ["empty"], duplicate_of: "x" }, heavy_use: { since: "2025-07-01" }, other: 1 })).toBe(true);
    expect(metadataOnContract({ enrichment: { content_hash: "h", client_specific: true, summary: null } })).toBe(true);
    // A quality flag the drafting filter doesn't know, or a flag stored as a string, is skipped silently in SQL.
    expect(metadataOnContract({ refine: { content_hash: "h", quality: ["pointer-only"] } })).toBe(false);
    expect(metadataOnContract({ refine: { content_hash: "h", quality: "empty" } })).toBe(false);
    // "true" as a string never equals 1 in json_extract, so the one-client penalty would not apply.
    expect(metadataOnContract({ enrichment: { content_hash: "h", client_specific: "true" } })).toBe(false);
  });
});
