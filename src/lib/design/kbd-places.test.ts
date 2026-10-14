import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.tsx$/.test(name) && !/\.test\.tsx$/.test(name) ? [path] : [];
  });
}

/**
 * DESIGN.md rule 11 (D-198): a key hint is drawn on the top bar's Search and Ask, inside the
 * palette and the shortcuts sheet, in a tooltip, and on the screen's one primary submit as ⌘↵.
 * Every other shortcut is named in its control's tooltip ("Draft this answer · D") and listed in ?.
 */
const KEY_PLACES = new Set([
  "components/tsi/kbd-hint.tsx",
  "components/tsi/submit-button.tsx",
  "components/shell/palette-trigger.tsx",
  "components/shell/command-palette.tsx",
  "components/shell/shortcuts-dialog.tsx",
  "components/ask/ask-button.tsx",
  // Tab takes Ask's suggested text; the chip sits on the suggestion it accepts.
  "components/ask/composer.tsx",
  // Inside TooltipContent.
  "components/shell/rail.tsx",
]);

describe("key hints (rule 11)", () => {
  it("draws a key outside the agreed places only as the primary submit's ⌘↵", () => {
    const src = join(process.cwd(), "src");
    const offenders = sources(src).flatMap((file) => {
      const rel = file.slice(src.length + 1);
      if (KEY_PLACES.has(rel)) return [];
      const text = readFileSync(file, "utf8");
      const hints = [...text.matchAll(/<KbdHint[^>]*>([^<]*)<\/KbdHint>/g)].map((m) => m[1].trim()).filter((k) => k !== "⌘↵");
      const raw = /<kbd[\s>]/.test(text) ? ["<kbd>"] : [];
      return [...hints, ...raw].map((k) => `${rel}: ${k}`);
    });
    expect(offenders).toEqual([]);
  });
});
