import { execFileSync, spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

/** D-646 on a real repository: check:push's `changes` step, the hook's link check, and the union merge of DECISIONS.md. */
const ROOT = process.cwd();
const dir = mkdtempSync(join(tmpdir(), "change-checks-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const git = (...args: string[]) =>
  execFileSync(
    "git",
    ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args],
    {
      cwd: dir,
      encoding: "utf8",
    },
  ).trim();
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
const write = (file: string, body: string) => {
  mkdirSync(dirname(join(dir, file)), { recursive: true });
  writeFileSync(join(dir, file), body);
};
const commit = (message: string, files: Record<string, string>) => {
  for (const [file, body] of Object.entries(files)) write(file, body);
  git("add", "-A");
  git("commit", "-qm", message);
  return git("rev-parse", "HEAD");
};
const read = (file: string) => readFileSync(join(dir, file), "utf8");
const WHATS_NEW = "src/lib/tour/whats-new.ts";
const lines = (...entries: string[]) =>
  `const LINES: WhatsNewLine[] = [\n${entries.map((e) => `  { date: "2026-12-21", place: "RFPs", text: "${e}", ...writers },\n`).join("")}];\n`;

describe("the D-646 checks on a real repository", () => {
  git("init", "-q", "-b", "main");
  write(".gitattributes", readFileSync(join(ROOT, ".gitattributes"), "utf8"));
  commit("start", {
    [WHATS_NEW]: lines("Old."),
    "src/app/page.tsx": "export default 1;\n",
    "docs/a.md": "See [b](b.md).\n",
    "docs/b.md": "B\n",
    "docs/DECISIONS.md":
      "| Id | Title |\n|---|---|\n| D-001 | One |\n\n## D-001 · One\n\n- One.\n",
  });
  git("update-ref", "refs/remotes/origin/main", "main");

  it("refuses a screen change after a merge of main brings another PR's What is new line", () => {
    git("checkout", "-qb", "screen");
    commit("screen change", { "src/app/page.tsx": "export default 2;\n" });
    git("checkout", "-q", "main");
    commit("other PR", { [WHATS_NEW]: lines("Other PR's line.", "Old.") });
    git("update-ref", "refs/remotes/origin/main", "main");
    git("checkout", "-q", "screen");
    git("merge", "-q", "--no-edit", "main");
    const refused = script("changes");
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain("src/app/page.tsx");

    commit("its own line", {
      [WHATS_NEW]: lines("This PR's line.", "Other PR's line.", "Old."),
    });
    expect(script("changes").status).toBe(0);
  });

  it("takes Whats-new: none with a reason", () => {
    git("checkout", "-qb", "quiet", "main");
    commit("rename a prop\n\nWhats-new: none, a prop name only", {
      "src/app/page.tsx": "export default 3;\n",
    });
    expect(script("changes").status).toBe(0);
  });

  it("refuses a link to a deleted doc, in check:push and in the hook for a Markdown-only push", () => {
    git("checkout", "-qb", "docs", "main");
    git("rm", "-q", "docs/b.md");
    git("commit", "-qm", "delete b");
    const sha = git("rev-parse", "HEAD");
    const refused = script("changes");
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain("docs/a.md: b.md");
    const hook = script(
      "hook",
      `refs/heads/docs ${sha} refs/heads/docs ${"0".repeat(40)}\n`,
    );
    expect(hook.status).toBe(1);
    expect(hook.stderr).toContain("docs/a.md: b.md");

    commit("fix the link", { "docs/a.md": "No link now.\n" });
    const fixed = git("rev-parse", "HEAD");
    expect(
      script(
        "hook",
        `refs/heads/docs ${fixed} refs/heads/docs ${"0".repeat(40)}\n`,
      ).status,
    ).toBe(0);
  });

  it("lets a change through past an older dead link it does not touch, and names it", () => {
    git("checkout", "-qb", "older", "main");
    commit("a dead link reaches main some other way", {
      "docs/old.md": "[x](missing.md)\n",
    });
    git("update-ref", "refs/remotes/origin/main", "older");
    const sha = commit("unrelated doc", { "docs/new.md": "New.\n" });
    const hook = script(
      "hook",
      `refs/heads/older ${sha} refs/heads/older ${"0".repeat(40)}\n`,
    );
    expect(hook.status).toBe(0);
    expect(hook.stderr).toContain("docs/old.md: missing.md");
    git("update-ref", "refs/remotes/origin/main", "main");
  });

  it("merges two PRs that each add a decision without a conflict, keeping both rows and both entries", () => {
    const add = (branch: string, id: string) => {
      git("checkout", "-qb", branch, "main");
      const text = read("docs/DECISIONS.md").replace(
        "| D-001 | One |\n",
        `| D-001 | One |\n| ${id} | New |\n`,
      );
      commit(id, {
        "docs/DECISIONS.md": `${text}\n## ${id} · New\n\n- ${id} rule.\n`,
      });
    };
    add("d2", "D-002");
    add("d3", "D-003");
    git("merge", "-q", "--no-edit", "d2");
    const merged = read("docs/DECISIONS.md");
    expect(merged).not.toMatch(/^(<<<<<<<|=======|>>>>>>>)/m);
    expect(merged).toMatch(
      /\| D-001 \| One \|\n\| D-00[23] \| New \|\n\| D-00[23] \| New \|\n/,
    );
    expect(merged).toContain("- D-002 rule.");
    expect(merged).toContain("- D-003 rule.");
  });
}, 60_000);
