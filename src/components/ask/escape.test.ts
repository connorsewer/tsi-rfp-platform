import { describe, expect, it } from "vitest";
import { escapeDoes } from "./escape";

const idle = { running: false, full: false, draft: "", untouched: [] };

describe("Esc in Ask", () => {
  it("stops a running turn, whatever the size or draft", () => {
    expect(escapeDoes({ ...idle, running: true })).toBe("stop");
    expect(escapeDoes({ ...idle, running: true, full: true, draft: "my words" })).toBe("stop");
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
