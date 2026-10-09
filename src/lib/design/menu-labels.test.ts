import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Design audit D (S1): a menu's label is Base UI's `Menu.GroupLabel`, which throws without a group
 * around it ("MenuGroupContext is missing"), and the error takes the whole page down when the menu
 * opens. Every `DropdownMenuLabel` sits inside a `DropdownMenuGroup`, as the app's other menus do.
 */
function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.tsx$/.test(name) && !/\.test\.tsx$/.test(name) ? [path] : [];
  });
}

/** The labels in `text` that no open group holds, by line. */
function looseLabels(text: string): number[] {
  let open = 0;
  const loose: number[] = [];
  for (const m of text.matchAll(/<(\/?)DropdownMenu(Group|Label)\b[^>]*?(\/?)>/g)) {
    const [, closing, kind, selfClosing] = m;
    if (kind === "Group") open += closing ? -1 : selfClosing ? 0 : 1;
    else if (!closing && open <= 0) loose.push(text.slice(0, m.index).split("\n").length);
  }
  return loose;
}

describe("menu labels", () => {
  it("sit inside a group, so opening the menu can't crash the page", () => {
    const src = join(process.cwd(), "src");
    const offenders = sources(src)
      .filter((file) => !file.includes(join("components", "ui")))
      .flatMap((file) => looseLabels(readFileSync(file, "utf8")).map((line) => `${file.slice(src.length + 1)}:${line}`));
    expect(offenders).toEqual([]);
  });

  it("finds a label outside a group, and none inside one", () => {
    expect(looseLabels("<DropdownMenuContent>\n  <DropdownMenuLabel>Yours</DropdownMenuLabel>\n</DropdownMenuContent>")).toEqual([2]);
    expect(looseLabels("<DropdownMenuGroup>\n  <DropdownMenuLabel className=\"x\">Yours</DropdownMenuLabel>\n</DropdownMenuGroup>\n<DropdownMenuLabel>After</DropdownMenuLabel>")).toEqual([4]);
  });
});
