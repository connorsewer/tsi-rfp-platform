import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * D-164. Server-rendered times follow the viewer's own time zone only on pages that call
 * `await showViewerTimes()` before they format anything; a page that forgets shows the team's
 * clock instead. Every page calls it, except the ones that only redirect or re-export another page.
 */
const EXEMPT: Record<string, string> = {
  "page.tsx": "redirects to /today",
  "work/page.tsx": "redirects to /today",
  "people/page.tsx": "re-exports settings/people/page.tsx",
  "settings/system/cases/page.tsx": "redirects to /settings/system/labels#reads",
};

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : [path];
  });
}

describe("every page shows times on the viewer's clock (D-164)", () => {
  const app = join(process.cwd(), "src", "app");
  const pages = files(app).filter((f) => /[/\\]page\.tsx$/.test(f));

  it("finds the pages", () => {
    expect(pages.length).toBeGreaterThan(30);
  });

  it("calls showViewerTimes", () => {
    const missing = pages
      .map((f) => relative(app, f).split("\\").join("/"))
      .filter((rel) => !EXEMPT[rel])
      .filter((rel) => !/await showViewerTimes\(\)/.test(readFileSync(join(app, rel), "utf8")));
    expect(missing).toEqual([]);
  });
});
