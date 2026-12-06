import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * AGENTS.md rule 9 (D-090): a super admin changes a policy value on /policy while the app runs, so code reads
 * `policy.x.y` when it runs. A module-level constant keeps the value the file saw when it loaded.
 */
const files = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === "node_modules" ? [] : files(path);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });

describe("policy is read at call time (D-615)", () => {
  it("no module-level constant holds a policy value", () => {
    const held = files(join(process.cwd(), "src")).flatMap((path) =>
      readFileSync(path, "utf8")
        .split("\n")
        .map((line, i) => ({ line, at: `${path.slice(process.cwd().length + 1)}:${i + 1}` }))
        .filter(({ line }) => /^(export )?const \w+\s*(:[^=]+)?=(?!\s*(async\s*)?\(?[\w\s,]*\)?\s*=>).*\bpolicy\.\w+/.test(line))
        .map(({ at }) => at),
    );
    expect(held).toEqual([]);
  });
});
