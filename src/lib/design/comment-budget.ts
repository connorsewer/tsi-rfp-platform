import { readFileSync } from "node:fs";
import { join } from "node:path";
import { sources } from "./comment-guard";
import { commentLines } from "./comments-only";

/** D-617. The folder a file counts against: `lib/decide`, `components/write`, `app/rfps`, or a top-level name. */
export function budgetFolder(path: string): string {
  const parts = path.split("/");
  return parts.length > 2 ? `${parts[0]}/${parts[1]}` : parts[0];
}

/** The budget file itself: its reasons are records, so raising another folder never moves `lib/design`. */
export const BUDGET_FILE = "src/lib/design/comment-budget-left.ts";

/** D-617. The number to write when a folder must rise: the next multiple of ten, so a stack of PRs seldom edits one line twice. */
export const raisedTo = (count: number) => Math.ceil(count / 10) * 10;

/** Comment lines in each folder for these files (paths from the repo root), tests and the budget file left out. */
export function folderCounts(files: Iterable<{ path: string; text: string }>): Map<string, number> {
  const out = new Map<string, number>();
  for (const { path, text } of files) {
    if (/\.test\.[cm]?[jt]sx?$/.test(path) || path === BUDGET_FILE) continue;
    const folder = budgetFolder(path.slice("src/".length));
    out.set(folder, (out.get(folder) ?? 0) + commentLines(path, text));
  }
  return out;
}

/** Comment lines in each folder of src: what `comment-budget-left.ts` holds the code to. */
export function commentCounts(root = process.cwd()): Map<string, number> {
  return folderCounts(sources(root, join(root, "src")).map((path) => ({ path, text: readFileSync(join(root, path), "utf8") })));
}
