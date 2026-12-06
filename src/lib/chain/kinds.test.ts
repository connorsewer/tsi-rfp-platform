import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/** Every file under src/lib that defines a background kind, by its import path. */
function definers(dir = path.join(process.cwd(), "src/lib")): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) return definers(full);
    if (!/\.tsx?$/.test(e.name) || /\.test\.tsx?$/.test(e.name)) return [];
    // Any call, also one inside a loop; never the definition in queue.ts.
    if (!/(?<!function )\bdefineJobKind\(/.test(fs.readFileSync(full, "utf8"))) return [];
    return ["@/" + path.relative(path.join(process.cwd(), "src"), full).replace(/\\/g, "/").replace(/\.tsx?$/, "")];
  });
}

describe("the worker started at boot knows every background kind", () => {
  it("kinds.ts imports each module that calls defineJobKind", () => {
    const kinds = fs.readFileSync(path.join(process.cwd(), "src/lib/chain/kinds.ts"), "utf8");
    const imported = (spec: string) => kinds.includes(`import "${spec}";`) || (spec.startsWith("@/lib/chain/") && kinds.includes(`import "./${spec.slice("@/lib/chain/".length)}";`));
    const found = definers();
    expect(found).toContain("@/lib/chain/steps");
    expect(found).not.toContain("@/lib/chain/queue");
    expect(found.filter((spec) => !imported(spec))).toEqual([]);
  });
});
