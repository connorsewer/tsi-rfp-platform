import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { forPlatform } from "./kbd-hint";

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.tsx$/.test(name) && !/\.test\.tsx$/.test(name) ? [path] : [];
  });
}

/** Connor, 9 Oct: TSI runs Windows. A key a Windows user reads says Ctrl, never ⌘. */
describe("keys on Windows", () => {
  it("names the keys in prose, hints and tooltips as Windows does", () => {
    expect(forPlatform("Press ⌘K on any page. ⌘Z takes it back.", false)).toBe("Press Ctrl+K on any page. Ctrl+Z takes it back.");
    expect(forPlatform("Full size (⌘⇧J)", false)).toBe("Full size (Ctrl+Shift+J)");
    expect(forPlatform("⌘↵", false)).toBe("Ctrl+Enter");
    expect(forPlatform("⌘\\", false)).toBe("Ctrl+\\");
    expect(forPlatform("⌘K", true)).toBe("⌘K");
  });

  it("shows ⌘ only through a part that swaps it on Windows", () => {
    const src = join(process.cwd(), "src");
    // A line that names ⌘ passes it to KbdHint, PlatformKeys, usePlatformKeys' `keys(...)`, a SubmitButton or menu `keys`/`shortcut`, or is a comment.
    const through = /KbdHint|PlatformKeys|keys\(|forPlatform|keys\.replace|\{\/\*|isMac\(\)|keys(=| = )"|keys \? "|shortcut: "|^\s*(\/\/|\*|\/\*)|^\s*⌘[^<]*$/;
    const offenders = sources(src).flatMap((file) =>
      readFileSync(file, "utf8")
        .split("\n")
        .map((line, i) => [line, i + 1] as const)
        .filter(([line]) => line.includes("⌘") && !through.test(line))
        .map(([line, n]) => `${file.slice(src.length + 1)}:${n}: ${line.trim().slice(0, 100)}`),
    );
    // The Ask panel's two tooltips are the Ask thread's; the change is routed to it.
    expect(offenders.filter((o) => !o.startsWith("components/ask/ask-panel.tsx"))).toEqual([]);
  });
});
