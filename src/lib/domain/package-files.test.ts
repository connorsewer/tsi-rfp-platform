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
  "lib/extract/source-pages.ts": "a citation or an expert's link opens a removed file by its id",
};

/** Raw SQL that reads package_items and must see removed files too, with why. */
const SQL_SEES_REMOVED: Record<string, string> = {
  "lib/export/rfp-archive.ts": "the archive keeps every file the RFP ever had",
  "lib/rfp/delete.ts": "deleting an RFP deletes every file",
  "lib/shell/counts.ts": "only the newest rowid, to know something changed",
  "lib/rfp/crm-tracked.ts": "an RFP that ever had a file is not a CRM-only record",
  "lib/rfp/worked.ts": "an RFP that ever had a file was worked on",
};

const src = join(process.cwd(), "src");
const files = sources(src).map((path) => ({ file: path.slice(src.length + 1), text: readFileSync(path, "utf8") }));

describe("files on an RFP", () => {
  it("are listed only through onPackage", () => {
    const offenders = files.filter(({ file, text }) => !SEES_REMOVED[file] && /eq\((?:\w+\.)?package_items\.rfp_id\b/.test(text)).map((f) => f.file);
    expect(offenders).toEqual([]);
  });

  it("are left out of raw SQL unless it says removed_at", () => {
    const offenders = files.filter(({ file, text }) => !SQL_SEES_REMOVED[file] && /(?:from|join) package_items\b/.test(text) && !/removed_at is null/.test(text)).map((f) => f.file);
    expect(offenders).toEqual([]);
  });

  it("names no reader here that no longer reads by rfp_id", () => {
    const stale = Object.keys(SEES_REMOVED).filter((file) => !files.some((f) => f.file === file && /package_items\.rfp_id\b/.test(f.text)));
    expect(stale).toEqual([]);
  });
});
