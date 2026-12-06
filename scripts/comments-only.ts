import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { commentsOnly } from "../src/lib/design/comments-only";

/**
 * D-617. Proves a branch changed comments and nothing else in its TypeScript files: every file the branch changed
 * since its merge base with main reads the same once comments are dropped, and keeps every directive comment.
 * Usage: npx tsx scripts/comments-only.ts [base-ref] [paths...]   (default: the merge base with origin/main, every file)
 */
const git = (...args: string[]) => execFileSync("git", args, { encoding: "utf8" });
const [ref, ...paths] = process.argv.slice(2);
const base = git("rev-parse", ref ?? git("merge-base", "HEAD", "origin/main").trim()).trim();
const changed = (filter: string) =>
  git("diff", "--name-only", `--diff-filter=${filter}`, base, "--", ...(paths.length ? paths : ["."]))
    .split("\n")
    .filter((p) => /\.tsx?$/.test(p));
const files = changed("MD");
const added = changed("AR");

let failed = 0;
for (const path of files) {
  const before = git("show", `${base}:${path}`);
  const after = existsSync(path) ? readFileSync(path, "utf8") : "";
  const r = commentsOnly(path, before, after);
  if (!r.same) {
    failed++;
    console.log(`${path}: ${r.why}`);
  }
}
for (const path of added) console.log(`${path}: added by the branch, so not a comment cut; review it as code`);
console.log(`${files.length} files read against ${base.slice(0, 8)}; ${failed} changed more than comments.`);
process.exit(failed ? 1 : 0);
