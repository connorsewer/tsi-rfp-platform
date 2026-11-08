import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// Approving is an always-human act (AGENTS rule 12): only the button that says so may approve. The shortcut and the
// form's submit are bound once, whatever state the editor is in, so reading where each press goes covers every state.
const source = readFileSync(path.join(__dirname, "content-editor.tsx"), "utf8");
const saves = [...source.matchAll(/saveAs\("(\w+)"\)/g)].map((m) => ({ mode: m[1], at: m.index! }));

describe("the Library editor's saves", () => {
  it("approves from the Save and approve button alone", () => {
    const approves = saves.filter((s) => s.mode === "approve");
    expect(approves).toHaveLength(1);
    const button = source.slice(approves[0].at, source.indexOf("</Button>", approves[0].at));
    expect(button).toMatch(/>\s*Save and approve\s*$/);
  });

  it("saves for review from ⌘↵ and from the form's submit", () => {
    const shortcut = source.match(/keys: "mod\+enter"[^\n]*/)?.[0] ?? "";
    expect(shortcut).toContain('run: () => saveAs("review")');
    const onSubmit = source.slice(source.indexOf("onSubmit={"), source.indexOf("}}", source.indexOf("onSubmit={")));
    expect(onSubmit).toContain('saveAs("review")');
    expect(saves.filter((s) => s.mode === "review")).toHaveLength(2);
    expect(saves.every((s) => s.mode === "review" || s.mode === "approve")).toBe(true);
  });

  it("calls the approving save only from inside the approve path", () => {
    expect(source.match(/saveAndApprove\s*\?\s*saveAndApprove\s*:\s*save/g)).toHaveLength(1);
    expect(source).toMatch(/const approve = mode === "approve";/);
    expect(source).not.toMatch(/\bsubmit\(/);
  });
});
