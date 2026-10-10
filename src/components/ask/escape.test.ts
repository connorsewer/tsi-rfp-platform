import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { escapeDoes } from "./escape";

const idle = { running: false, full: false, draft: "", untouched: [] };

describe("Esc in Ask", () => {
  it("stops a running turn, whatever the size or draft", () => {
    expect(escapeDoes({ ...idle, running: true })).toBe("stop");
    expect(escapeDoes({ ...idle, running: true, full: true, draft: "my words" })).toBe("stop");
  });

  it("puts away a block opened wide after stopping, before leaving full size (R9: stop, wide, dock, close)", () => {
    expect(escapeDoes({ ...idle, running: true, wide: true, full: true })).toBe("stop");
    expect(escapeDoes({ ...idle, wide: true, full: true, draft: "my words" })).toBe("wide");
    expect(escapeDoes({ ...idle, wide: true })).toBe("wide");
    expect(escapeDoes({ ...idle, wide: false, full: true })).toBe("dock");
  });

  it("goes back to the panel from full size", () => {
    expect(escapeDoes({ ...idle, full: true })).toBe("dock");
    expect(escapeDoes({ ...idle, full: true, draft: "my words" })).toBe("dock");
  });

  it("closes an idle docked panel with an empty or untouched draft", () => {
    expect(escapeDoes(idle)).toBe("close");
    expect(escapeDoes({ ...idle, draft: "  \n" })).toBe("close");
    expect(escapeDoes({ ...idle, draft: "Summarise this RFP", untouched: ["Summarise this RFP", null] })).toBe("close");
  });

  it("never discards words the person wrote", () => {
    expect(escapeDoes({ ...idle, draft: "my words" })).toBeNull();
    expect(escapeDoes({ ...idle, draft: "Summarise this RFP, briefly", untouched: ["Summarise this RFP"] })).toBeNull();
  });
});

describe("the panel's Esc", () => {
  it("counts a picked suggestion, the question being edited and a page's prompt as untouched", () => {
    const panel = readFileSync("src/components/ask/ask-panel.tsx", "utf8");
    expect(panel).toMatch(/untouched: \[took\?\.prompt, editing\?\.question, picked\]/);
    expect(panel).toMatch(/setPicked\(text\);\s*setDraft\(text\);/);
  });
});
