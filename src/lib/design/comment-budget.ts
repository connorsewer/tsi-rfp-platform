import { readFileSync } from "node:fs";
import { join } from "node:path";
import { sources } from "./comment-guard";
import { commentLines } from "./comments-only";

/** D-617. The folder a file counts against: `lib/decide`, `components/write`, `app/rfps`, or a top-level name. */
export function budgetFolder(path: string): string {
  const parts = path.split("/");
  return parts.length > 2 ? `${parts[0]}/${parts[1]}` : parts[0];
}

/** Comment lines in each folder of src, tests left out: what `comment-budget-left.ts` holds the code to. */
export function commentCounts(root = process.cwd()): Map<string, number> {
  const out = new Map<string, number>();
  for (const file of sources(root, join(root, "src"))) {
    if (/\.test\.[cm]?[jt]sx?$/.test(file)) continue;
    const folder = budgetFolder(file.slice("src/".length));
    out.set(folder, (out.get(folder) ?? 0) + commentLines(file, readFileSync(join(root, file), "utf8")));
  }
  return out;
}
