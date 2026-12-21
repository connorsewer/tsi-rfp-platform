/**
 * `npx tsx scripts/push-check.ts hook`  (from .githooks/pre-push, with git's ref lines on stdin)
 * `npx tsx scripts/push-check.ts begin` (the first step of `npm run check:push`)
 * `npx tsx scripts/push-check.ts changes` (a step of `npm run check:push`: What is new and Markdown links, D-646)
 * `npx tsx scripts/push-check.ts stamp` (the last step of `npm run check:push`)
 *
 * The decisions are in src/lib/deps/push-check.ts, whats-new-check.ts and markdown-links.ts.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { byChange, deadLinks, type DeadLink } from "@/lib/deps/markdown-links";
import {
  decidePush,
  parsePushLines,
  treeToStamp,
  type Push,
} from "@/lib/deps/push-check";
import { decideWhatsNew, WHATS_NEW_FILE } from "@/lib/deps/whats-new-check";

const git = (...args: string[]) =>
  execFileSync("git", args, {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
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

/** The dead relative links in the Markdown files of a commit, read from its tree, not from the working folder. */
function deadLinksAt(sha: string): DeadLink[] {
  const paths = git("ls-tree", "-r", "--name-only", "-z", sha)
    .split("\0")
    .filter(Boolean);
  const known = new Set(paths);
  for (const p of paths)
    for (let i = p.indexOf("/"); i > 0; i = p.indexOf("/", i + 1))
      known.add(p.slice(0, i));
  const markdown = paths.filter((p) => p.endsWith(".md"));
  return deadLinks(readBlobs(sha, markdown), (p) => known.has(p));
}

/** One `git cat-file --batch` for every file, not one process per file. */
function readBlobs(sha: string, paths: string[]) {
  const out = execFileSync("git", ["cat-file", "--batch"], {
    input: paths.map((p) => `${sha}:${p}\n`).join(""),
    maxBuffer: 256 * 1024 * 1024,
  });
  let at = 0;
  return paths.map((path) => {
    const end = out.indexOf(10, at);
    const size = Number(out.toString("utf8", at, end).split(" ")[2]);
    const text = out.toString("utf8", end + 1, end + 1 + size);
    at = end + 1 + size + 1;
    return { path, text };
  });
}

const linkList = (dead: DeadLink[]) =>
  dead.map((d) => `  ${d.file}: ${d.link}`).join("\n");

/** Fails on dead links in, or pointing at, the files this change touches; names the others and lets them by. */
function linksOk(sha: string, changed: string[], who: string): boolean {
  const { ours, others } = byChange(deadLinksAt(sha), changed);
  if (others.length > 0)
    console.warn(
      `${who}: ${others.length} older dead link(s) in Markdown this change does not touch (D-646), for a docs fix:\n${linkList(others)}`,
    );
  if (ours.length === 0) return true;
  console.error(
    `${who}: ${ours.length} relative link(s) in Markdown this change touches point at no file (D-646):\n${linkList(ours)}\nFix or remove each link, commit, and run npm run check:push again.`,
  );
  return false;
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
  if (!decision.ok) {
    console.error(`pre-push: ${decision.reason}`);
    return 1;
  }
  // Markdown-only pushes skip check:push, so the hook reads their links itself; it takes about a second.
  for (const { update, files } of pushes) {
    if (isZero(update.localSha) || update.remoteRef.startsWith("refs/tags/"))
      continue;
    if (!linksOk(update.localSha, files, "pre-push")) return 1;
  }
  return 0;
}

function changes(): number {
  const head = git("rev-parse", "HEAD");
  const base = tryGit("merge-base", "origin/main", head);
  if (!base) {
    console.error(
      "check:push: no origin/main to compare with. Run git fetch origin main, then npm run check:push again.",
    );
    return 1;
  }
  const files = git("diff", "--name-only", base, head)
    .split("\n")
    .filter(Boolean);
  const whatsNew = decideWhatsNew({
    files,
    base: tryGit("show", `${base}:${WHATS_NEW_FILE}`),
    head: tryGit("show", `${head}:${WHATS_NEW_FILE}`) ?? "",
    messages: git("log", "--format=%B%x00", `${base}..${head}`).split("\0"),
  });
  if (!whatsNew.ok) console.error(`check:push: ${whatsNew.reason}`);
  const links = linksOk(head, files, "check:push");
  return whatsNew.ok && links ? 0 : 1;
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

const modes: Record<string, () => number> = { hook, begin, changes, stamp };
const mode = modes[process.argv[2] ?? ""];
if (!mode) {
  console.error("Usage: tsx scripts/push-check.ts hook|begin|changes|stamp");
  process.exit(2);
}
// Outside a git repository (a copied tree), there is nothing to record.
process.exit(tryGit("rev-parse", "--git-dir") === null ? 0 : mode());
