import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// R9: full size as a workspace, and a table opened wide. Guards over the source, as the panel's other rules are held.

const src = (path: string) => readFileSync(join(process.cwd(), path), "utf8");
const panel = src("src/components/ask/ask-panel.tsx");
const shell = src("src/components/shell/app-shell.tsx");
const wide = src("src/components/ask/wide-block.tsx");

describe("the workspace (R9)", () => {
  it("adds no motion package: the layout settles by the app's own blur, and widths never animate", () => {
    const pkg = JSON.parse(src("package.json")) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
    expect({ ...pkg.dependencies, ...pkg.devDependencies }).not.toHaveProperty("motion");
    for (const s of [panel, shell, wide]) expect(s).not.toMatch(/from "motion|framer-motion/);
    expect(shell).not.toMatch(/transition-\[?width|transition-all/);
  });

  it("puts no page tip over the workspace: the tip lives in the page's own title row (D-198), which full size covers", () => {
    expect(shell).not.toMatch(/<PageHint/);
  });

  it("shows the column in place of the History button, never both, and never in the sheet", () => {
    expect(panel).toMatch(/const columnShown = full && workspace !== "one"/);
    expect(panel).toMatch(/\{columnShown && \(\s*<div ref=\{conversationsNav\}/);
    expect(panel).toMatch(/\{!columnShown && \(\s*<Conversations/);
    // The sheet is the one layout without a dock: the panel's default is "one".
    expect(panel).toMatch(/workspace = "one"/);
  });

  it("keeps the page live beside the column, inert only while a table lies over it or the dock covers it", () => {
    expect(shell).toMatch(/inert=\{\(full && roomy && \(!three \|\| covered\)\) \|\| undefined\}/);
  });

  it("takes the conversation under a wide table out of the tab and reading order, keeping the column and the live region live", () => {
    expect(panel).toMatch(/const overConversation = !!wide && !wide\.awaitingFull && !onCanvasNow/);
    expect(panel).toMatch(/<div ref=\{live\} aria-live="polite" className="sr-only" \/>\s*\{\/\*[^*]*\*\/\}\s*<div inert=\{overConversation \|\| undefined\}/);
    expect(panel).toMatch(/\{overConversation && <div className="absolute inset-0 z-10">/);
    // The conversations column sits beside, before the covered part, never inside it.
    expect(panel.indexOf("<ConversationsColumn")).toBeLessThan(panel.indexOf("inert={overConversation"));
  });

  it("puts the canvas and the wide table outside any live region or tablist (the panel keeps its one)", () => {
    const canvas = shell.slice(shell.indexOf('id="ask-canvas"') - 200, shell.indexOf('id="ask-canvas"') + 200);
    expect(canvas).not.toMatch(/aria-live|role="tablist"|role="status"/);
    expect(wide).not.toMatch(/aria-live|role="tablist"|role="status"|role="alert"/);
    expect(panel.match(/aria-live/g)).toHaveLength(1);
  });

  it("keeps which table is wide in the panel, never in the address", () => {
    expect(panel).not.toMatch(/useQueryState\("wide|searchParams\.set\("wide/);
    expect(panel).toMatch(/useState<\(Wide & \{ conversation: string \| null; awaitingFull: boolean \}\) \| null>\(null\)/);
  });

  it("draws the wide table from the block the answer drew: the same rows, the same Copy, nothing read again", () => {
    expect(wide).toMatch(/<TableBlockView block=\{wide\.block\} say=\{say\} wide \/>/);
    expect(wide).not.toMatch(/fetch\(|readView|useAsk/);
  });

  it("puts the table away when the conversation changes or a new one starts", () => {
    expect(panel).toMatch(/wide\.conversation !== askId\)\) setWide\(null\)/);
    const fresh = panel.slice(panel.indexOf("const newConversation"), panel.indexOf("const newConversation") + 300);
    expect(fresh).toMatch(/setWide\(null\)/);
  });

  it("moves focus into the wide table on opening and back to Open wide on Back", () => {
    expect(wide).toMatch(/backButton\.current\?\.focus/);
    expect(panel).toMatch(/opener\?\.isConnected\) opener\.focus/);
  });
});
