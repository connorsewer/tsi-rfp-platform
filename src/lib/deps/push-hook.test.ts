import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

/** The hook script on a real repository: a stamp from check:push's first and last steps lets only that tree through. */
const ROOT = process.cwd();
const dir = mkdtempSync(join(tmpdir(), "push-hook-"));
const git = (...args: string[]) =>
  execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();
const script = (mode: string, input = "") =>
  spawnSync(
    join(ROOT, "node_modules/.bin/tsx"),
    [
      "--tsconfig",
      join(ROOT, "tsconfig.json"),
      join(ROOT, "scripts/push-check.ts"),
      mode,
    ],
    { cwd: dir, input, encoding: "utf8" },
  );
const commit = (file: string, body: string) => {
  writeFileSync(join(dir, file), body);
  git("add", "-A");
  git(
    "-c",
    "user.name=t",
    "-c",
    "user.email=t@example.com",
    "commit",
    "-qm",
    file,
  );
  return git("rev-parse", "HEAD");
};
const pushLine = (sha: string) =>
  `refs/heads/b ${sha} refs/heads/b ${"0".repeat(40)}\n`;

afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("the pre-push hook on a real repository", () => {
  git("init", "-q");
  const base = commit("a.ts", "export const a = 1;\n");
  git("update-ref", "refs/remotes/origin/main", base);

  it("lets the checked commit through and refuses the next one", () => {
    const checked = commit("b.ts", "export const b = 1;\n");
    expect(script("begin").status).toBe(0);
    expect(script("stamp").status).toBe(0);
    expect(script("hook", pushLine(checked)).status).toBe(0);
    const next = commit("b.ts", "export const b = 2;\n");
    const refused = script("hook", pushLine(next));
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain("npm run check:push");
  });

  it("stamps nothing when a commit lands while the check runs", () => {
    expect(script("begin").status).toBe(0);
    const moved = commit("c.ts", "export const c = 1;\n");
    expect(script("stamp").status).toBe(0);
    expect(script("hook", pushLine(moved)).status).toBe(1);
  });
}, 60_000);
