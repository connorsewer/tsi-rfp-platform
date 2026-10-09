import { describe, expect, it } from "vitest";
import { evidenceKey, frontTab, shownTab } from "./right-dock";

describe("right dock", () => {
  it("shows the tab asked for while it is open, else the first open one", () => {
    const tab = (id: "evidence" | "ask") => ({ id, label: id, content: null });
    expect(shownTab([tab("evidence")], "ask")).toBe("evidence");
    expect(shownTab([tab("evidence"), tab("ask")], "ask")).toBe("ask");
    expect(shownTab([], "evidence")).toBe(null);
  });

  // Review finding 1: a citation in Ask opened Evidence behind it.
  it("puts the tab opened last in front", () => {
    // A citation clicked in Ask: Evidence comes forward, and again for another source.
    expect(frontTab({ ev: null, ask: "c-1" }, { ev: "e-1", ask: "c-1" }, "ask")).toBe("evidence");
    expect(frontTab({ ev: "e-1", ask: "c-1" }, { ev: "e-2", ask: "c-1" }, "ask")).toBe("evidence");
    // ⌘J or openAsk with Evidence open: Ask comes forward.
    expect(frontTab({ ev: "e-1", ask: null }, { ev: "e-1", ask: "new" }, "evidence")).toBe("ask");
    // A link that carries both opens on Evidence.
    expect(frontTab({ ev: null, ask: null }, { ev: "e-1", ask: "c-1" }, null)).toBe("evidence");
  });

  it("leaves the front alone when nothing new opened", () => {
    // The first turn names the conversation while the person reads a source.
    expect(frontTab({ ev: "e-1", ask: "new" }, { ev: "e-1", ask: "c-1" }, "evidence")).toBe("evidence");
    // Evidence closed: the shell shows what is left.
    expect(frontTab({ ev: "e-1", ask: "c-1" }, { ev: null, ask: "c-1" }, "evidence")).toBe("evidence");
    expect(frontTab({ ev: "e-1", ask: "c-1" }, { ev: "e-1", ask: "c-1" }, "ask")).toBe("ask");
  });

  it("brings Evidence forward on ⌘\\ while it is behind Ask, and closes it only from the front", () => {
    expect(evidenceKey({ ev: "e-1", shown: "ask", last: "e-1" })).toEqual({ act: "front" });
    expect(evidenceKey({ ev: "e-1", shown: "evidence", last: "e-1" })).toEqual({ act: "close" });
    expect(evidenceKey({ ev: null, shown: "ask", last: "e-0" })).toEqual({ act: "open", ev: "e-0" });
    expect(evidenceKey({ ev: null, shown: null, last: null })).toEqual({ act: "open-empty" });
    expect(evidenceKey({ ev: null, open: true, shown: "evidence", last: null })).toEqual({ act: "close" });
    expect(evidenceKey({ ev: null, open: true, shown: "ask", last: null })).toEqual({ act: "front" });
  });
});
