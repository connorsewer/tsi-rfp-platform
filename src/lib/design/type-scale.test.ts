import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Text sizes come from the type scale in globals.css (text-meta, text-table, …).
 * A hand-typed size of 11 px or more has a token. Under 12 px there is one size, avatar initials at 10 px
 * (D-292, PR 6: nothing under 12 px but initials, with the name beside them).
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

  it("sets nothing under 12 px but an avatar's initials, and no size in rem or em by hand", () => {
    const src = join(process.cwd(), "src");
    const avatar = join("components", "tsi", "avatar.tsx");
    const offenders = sources(src).flatMap((file) =>
      [...readFileSync(file, "utf8").matchAll(/text-\[(\d*\.?\d+)(px|rem|em)\]/g)]
        .filter((m) => m[2] !== "px" || (Number(m[1]) < 12 && !(file.endsWith(avatar) && m[1] === "10")))
        .map((m) => `${file.slice(src.length + 1)}: ${m[0]}`),
    );
    expect(offenders).toEqual([]);
  });

  /**
   * Tailwind's own sizes bypass the scale (text-lg is 18/28, the scale's title is 18/24).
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
   * Text-reading is a size (15/24), not the face. Words a buyer reads (answers,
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
   * DESIGN.md rule 8 (D-206): 400 for content, 600 for titles and the one emphasized value
   * in a row, 500 on the labels of controls (buttons, tabs, the rail's items, pills, chips, tags) and on a row's
   * one title cell. These files hold one of those; anything else that reaches for font-medium picks 400 or 600 instead.
   */
  it("keeps 500 to control labels and a row's title cell", () => {
    const allowed = new Set([
      "app/global-error.tsx",
      "app/r/[token]/entry-view.tsx",
      "app/rfps/[rfp_id]/decision/page.tsx",
      "components/evidence/cite-pill.tsx",
      "components/evidence/evidence-panel.tsx",
      "components/intake/mailbox-actions.tsx",
      "components/intake/new-intake-dialog.tsx",
      "components/rfp/overview/brief.tsx",
      "components/rfp/overview/next-done.tsx",
      "components/rfp/rfp-drawer.tsx",
      "components/rfp/stage-bar.tsx",
      "components/shell/rail.tsx",
      "components/today/facet-chips.tsx",
      "components/today/queue.tsx",
      "components/today/welcome.tsx",
      "components/tsi/facet-menu.tsx",
      "components/tsi/identity-tag.tsx",
      "components/tsi/rich-text-editor.tsx",
      "components/tsi/state-pill.tsx",
      // Cohesion batch 11 (X-6): QueueRow, the one title of every workbench list row, is 500.
      "components/tsi/workbench.tsx",
      "components/tsi/sub-nav.tsx",
      "components/ui/button.tsx",
      "components/ui/input.tsx",
      "components/ui/tabs.tsx",
      "components/ui/toggle.tsx",
      "components/write/answer-list.tsx",
      // D-222: an exhibit's name is its row's title cell; Upload's "Tie to a requirement" is a control label.
      "components/exhibits/answer-exhibits.tsx",
      "components/exhibits/exhibits-view.tsx",
      // D-233, D-459: "Picture" and "Place it after" are control labels; a picture row's title is its row's title cell.
      "components/exhibits/put-picture.tsx",
      "components/exhibits/picture-choice.tsx",
      "components/exhibits/word-pictures.tsx",
      "components/write/facts-registry.tsx",
      // Cohesion batch 1 (X-7): a row's title cell is 500 on every table: package files, plan tasks, library used.
      "app/rfps/[rfp_id]/package/page.tsx",
      "components/decide/plan-rows.tsx",
      "components/write/library-used.tsx",
      // D-258: a reading row's question is its title, 500 like a QueueRow's; Used is the row's one figure.
      "components/library/reading-list.tsx",
      // D-288, D-289: the deadline chip and the Your move chip carry control labels, 500 like a tab's.
      "components/tsi/deadline-chip.tsx",
      "components/rfp/your-move-chip.tsx",
      // D-327 part c: an RFP's name is its panel row's title cell, 500 like a table's.
      "components/insights/panel.tsx",
      // D-338: Yes, No and Change and "What is right?" are control labels; the Yes, No, Changed chips carry them too.
      "components/review-link/statement-checks.tsx",
      "components/review-link/checked-statements.tsx",
      // D-451: Yes partly, Yes fully, No and the cost Yes and No are control labels on the same segmented radios.
      "components/write/sheet-marks.tsx",
      // D-516: the Lite bar's tabs are control labels, 500 like the stage bar's.
      "components/rfp/lite-bar.tsx",
      // PR 6: the control role is 500 by rule 8, so the roles file names it.
      "lib/design/roles.ts",
    ]);
    const src = join(process.cwd(), "src");
    const offenders = sources(src)
      .map((file) => file.slice(src.length + 1))
      .filter((file) => !allowed.has(file) && /\bfont-medium\b/.test(readFileSync(join(src, file), "utf8")));
    expect(offenders).toEqual([]);
  });
});
