import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Audit 2 CS-02: text sizes come from the type scale in globals.css (text-meta, text-table, …).
 * A hand-typed size of 11 px or more has a token; only the 9 and 10 px micro labels stay literal.
 */
function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

describe("type scale", () => {
  it("has no hand-typed text size that the scale covers", () => {
    const offenders = sources(join(process.cwd(), "src")).flatMap((file) =>
      [...readFileSync(file, "utf8").matchAll(/text-\[(\d+)px\]/g)].filter((m) => Number(m[1]) >= 11).map((m) => `${file}: ${m[0]}`),
    );
    expect(offenders).toEqual([]);
  });

  /**
   * Audit 3 CS3-09: Tailwind's own sizes bypass the scale (text-lg is 18/28, the scale's title is 18/24).
   * text-base stays allowed: 16px on touch inputs keeps iOS from zooming, with a pointer-fine: size after it.
   */
  it("has no Tailwind default text size outside components/ui", () => {
    const src = join(process.cwd(), "src");
    const offenders = sources(src)
      .filter((file) => !file.includes(join("components", "ui")))
      .flatMap((file) => [...readFileSync(file, "utf8").matchAll(/(?<![\w-])text-(xs|sm|lg|xl|[2-9]xl)(?![\w-])/g)].map((m) => `${file.slice(src.length + 1)}: ${m[0]}`));
    expect(offenders).toEqual([]);
  });

  /**
   * Design audit B9: text-reading is a size (15/24), not the face. Words a buyer reads (answers,
   * requirements, library text) wear Literata in read and edit, so every class list that sets the
   * reading size also sets font-reading (or is the .reading block). UI words take a UI size.
   */
  it("sets the reading face wherever it sets the reading size", () => {
    const src = join(process.cwd(), "src");
    const offenders = sources(src).flatMap((file) =>
      [...readFileSync(file, "utf8").matchAll(/(["'`])([^"'`\n]*?(?<![\w-])text-reading(?![\w-])[^"'`\n]*)\1/g)]
        .filter((m) => !/(?<![\w-])(font-reading|reading)(?![\w-])/.test(m[2].replace(/(?<![\w-])\S*text-reading/g, "")))
        .map((m) => `${file.slice(src.length + 1)}: ${m[2]}`),
    );
    expect(offenders).toEqual([]);
  });

  /**
   * Audit 2 CS-03, DESIGN.md Typography: 400 for content, 600 for titles and the one emphasized value
   * in a row, 500 only on button and tab labels. These files hold a button, tab, segment or the rail's
   * label-xs group label; anything else that reaches for font-medium picks 400 or 600 instead.
   */
  it("keeps 500 to button and tab labels", () => {
    const allowed = new Set([
      "app/global-error.tsx",
      "app/r/[token]/entry-view.tsx",
      "app/rfps/[rfp_id]/decision/page.tsx",
      "components/evidence/cite-pill.tsx",
      "components/evidence/evidence-panel.tsx",
      "components/intake/mailbox-actions.tsx",
      "components/intake/new-intake-dialog.tsx",
      "components/rfp/rfp-drawer.tsx",
      "components/rfp/stage-bar.tsx",
      "components/shell/rail.tsx",
      "components/today/facet-chips.tsx",
      "components/tsi/facet-menu.tsx",
      "components/tsi/rich-text-editor.tsx",
      "components/tsi/state-pill.tsx",
      "components/tsi/sub-nav.tsx",
      "components/ui/button.tsx",
      "components/ui/input.tsx",
      "components/ui/tabs.tsx",
      "components/ui/toggle.tsx",
      "components/write/answer-list.tsx",
      "components/write/facts-registry.tsx",
    ]);
    const src = join(process.cwd(), "src");
    const offenders = sources(src)
      .map((file) => file.slice(src.length + 1))
      .filter((file) => !allowed.has(file) && /\bfont-medium\b/.test(readFileSync(join(src, file), "utf8")));
    expect(offenders).toEqual([]);
  });
});
