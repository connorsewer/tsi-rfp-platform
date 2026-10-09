import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * DESIGN.md "there are no hand-built tables" (design audit B14, E component drift): a table is
 * ui/table, tabs are Base UI Tabs (ui/tabs, or the guide's stage stepper), a filter track is
 * Segmented. Nothing hand-builds a tablist or radiogroup.
 */
function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.tsx$/.test(name) && !/\.test\.tsx$/.test(name) ? [path] : [];
  });
}

const src = join(process.cwd(), "src");
const files = sources(src).map((path) => ({ file: path.slice(src.length + 1), text: readFileSync(path, "utf8") }));

describe("shared parts", () => {
  it("draws every table with ui/table", () => {
    expect(files.filter(({ file, text }) => file !== "components/ui/table.tsx" && /<table[\s>]/.test(text)).map((f) => f.file)).toEqual([]);
  });

  it("builds tabs and filter tracks from the shared parts", () => {
    expect(files.filter(({ text }) => /role="(tablist|radiogroup)"/.test(text)).map((f) => f.file)).toEqual([]);
  });
});
