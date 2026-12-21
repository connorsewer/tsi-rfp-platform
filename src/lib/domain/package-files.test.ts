import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Every list of an RFP's files goes through `onPackage`, so a file taken off by Undo of adding it leaves every page,
 * read and job at once. A new reader that lists files by `package_items.rfp_id` alone would show a removed file again.
 */
function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

/** Readers that must see removed files too, with why. */
const SEES_REMOVED: Record<string, string> = {
  "lib/domain/package-files.ts": "it defines onPackage and the removed-file reads",
  "lib/extract/not-in-new-version.ts": "a removed file still names the rows that came from it",
  "lib/ask/eval/run.ts": "the Ask replay finds a fixture file by name",
};

const src = join(process.cwd(), "src");
const files = sources(src).map((path) => ({ file: path.slice(src.length + 1), text: readFileSync(path, "utf8") }));

describe("files on an RFP", () => {
  it("are listed only through onPackage", () => {
    const offenders = files.filter(({ file, text }) => !SEES_REMOVED[file] && /eq\((?:\w+\.)?package_items\.rfp_id\b/.test(text)).map((f) => f.file);
    expect(offenders).toEqual([]);
  });

  it("names no reader here that no longer reads by rfp_id", () => {
    const stale = Object.keys(SEES_REMOVED).filter((file) => !files.some((f) => f.file === file && /package_items\.rfp_id\b/.test(f.text)));
    expect(stale).toEqual([]);
  });
});
