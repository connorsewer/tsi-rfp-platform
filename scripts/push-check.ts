/**
 * `npx tsx scripts/push-check.ts hook`  (from .githooks/pre-push, with git's ref lines on stdin)
 * `npx tsx scripts/push-check.ts begin` (the first step of `npm run check:push`)
 * `npx tsx scripts/push-check.ts stamp` (the last step of `npm run check:push`)
 *
 * The decisions are in src/lib/deps/push-check.ts.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import {
  decidePush,
  parsePushLines,
  treeToStamp,
  type Push,
} from "@/lib/deps/push-check";

const git = (...args: string[]) =>
  execFileSync("git", args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  }).trim();
const tryGit = (...args: string[]) => {
  try {
    return git(...args);
  } catch {
    return null;
  }
};
const isZero = (sha: string) => /^0+$/.test(sha);

/** Kept in the git folder of this worktree, never in the tree. */
const PASSED = "signet-check-push-passed";
const STARTED = "signet-check-push-started";
const gitPath = (name: string) => git("rev-parse", "--git-path", name);
const readJson = <T>(path: string): T | null =>
  existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as T) : null;

/** HEAD's tree, and whether nothing differs from it: no changed file and no new file git does not ignore. */
const now = () => ({
  tree: git("rev-parse", "HEAD^{tree}"),
  clean: git("status", "--porcelain", "--untracked-files=all") === "",
});

function changedFiles(localSha: string, remoteSha: string): string[] {
  const known =
    !isZero(remoteSha) &&
    tryGit("cat-file", "-e", `${remoteSha}^{commit}`) !== null;
  const base = known
    ? remoteSha
    : tryGit("merge-base", "origin/main", localSha);
  // With nothing to compare with, the push counts as changing code.
  if (!base) return ["(no base to compare with)"];
  const out = tryGit("diff", "--name-only", base, localSha);
  return out === null ? ["(diff failed)"] : out.split("\n").filter(Boolean);
}

function hook(): number {
  const pushes: Push[] = parsePushLines(readFileSync(0, "utf8")).map(
    (update) => ({
      update,
      tree: isZero(update.localSha)
        ? ""
        : (tryGit("rev-parse", `${update.localSha}^{tree}`) ?? ""),
      files: isZero(update.localSha)
        ? []
        : changedFiles(update.localSha, update.remoteSha),
    }),
  );
  const passed = readJson<{ tree: string }>(gitPath(PASSED));
  const decision = decidePush(pushes, passed?.tree ?? null);
  if (!decision.ok) console.error(`pre-push: ${decision.reason}`);
  return decision.ok ? 0 : 1;
}

function begin(): number {
  writeFileSync(gitPath(STARTED), JSON.stringify(now()));
  return 0;
}

function stamp(): number {
  const tree = treeToStamp(readJson(gitPath(STARTED)), now());
  rmSync(gitPath(STARTED), { force: true });
  if (!tree) {
    console.log(
      "check:push passed, but files changed or were not committed while it ran, so a push will be refused until it passes on committed files.",
    );
    return 0;
  }
  writeFileSync(gitPath(PASSED), JSON.stringify({ tree }));
  console.log(
    "check:push passed on the committed files. A push of them will go through.",
  );
  return 0;
}

const modes: Record<string, () => number> = { hook, begin, stamp };
const mode = modes[process.argv[2] ?? ""];
if (!mode) {
  console.error("Usage: tsx scripts/push-check.ts hook|begin|stamp");
  process.exit(2);
}
// Outside a git repository (a copied tree), there is nothing to record.
process.exit(tryGit("rev-parse", "--git-dir") === null ? 0 : mode());
