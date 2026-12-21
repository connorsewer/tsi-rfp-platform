import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * D-558. Undo of Confirm tier and plan takes an assignment back with `withdrawn_at`, so the tier in force is read
 * only through `tierHistory` and `currentTierAssignment` (decide/tier.ts), which leave a withdrawn row out. Any
 * other file that names the table may only write it (fixtures that insert, erase that clears a person's name).
 */
const ALLOWED = new Set(["src/lib/decide/tier.ts", "src/lib/domain/schema.ts", "src/lib/ask/eval/fixture.ts", "src/lib/evals/ui-fixture.ts", "src/lib/people/erase.ts"]);

function files(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) files(path, out);
    else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(path);
  }
  return out;
}

describe("the tier in force is read through one helper (D-558)", () => {
  it("names support_tier_assignments only in tier.ts and in files that write it", () => {
    const naming = files("src").filter((f) => readFileSync(f, "utf8").includes("support_tier_assignments"));
    expect(naming.filter((f) => !ALLOWED.has(f.replaceAll("\\", "/")))).toEqual([]);
  });

  it("the writers outside tier.ts only insert or clear a name", () => {
    for (const f of ["src/lib/ask/eval/fixture.ts", "src/lib/evals/ui-fixture.ts"]) {
      const lines = readFileSync(f, "utf8").split("\n").filter((l) => l.includes("support_tier_assignments"));
      expect(lines.every((l) => l.includes(".insert("))).toBe(true);
    }
  });
});
