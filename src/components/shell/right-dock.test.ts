import { describe, expect, it } from "vitest";
import { dockKey, evidenceCloseFocus, evidenceKey, frontTab, railFolds, shownTab } from "./right-dock";

describe("right dock", () => {
  it("shows the tab asked for while it is open, else the first open one", () => {
    const tab = (id: "evidence" | "ask") => ({ id, label: id, content: null });
    expect(shownTab([tab("evidence")], "ask")).toBe("evidence");
    expect(shownTab([tab("evidence"), tab("ask")], "ask")).toBe("ask");
    expect(shownTab([], "evidence")).toBe(null);
  });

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

  // Esc from Evidence goes back to the citation that opened it.
  it("gives focus back to the opener when Evidence closes from inside the dock, and leaves it where it is otherwise", () => {
    expect(evidenceCloseFocus({ fromDock: true, lost: true, opener: true, askOpen: true })).toBe("opener");
    expect(evidenceCloseFocus({ fromDock: true, lost: true, opener: false, askOpen: true })).toBe("composer");
    expect(evidenceCloseFocus({ fromDock: true, lost: true, opener: false, askOpen: false })).toBe("main");
    // ⌘\ pressed from the page, or the person already clicked elsewhere: focus stays.
    expect(evidenceCloseFocus({ fromDock: false, lost: false, opener: true, askOpen: true })).toBe("stay");
    // Back closed it and focus fell to the body: Ask behind takes it, else the page.
    expect(evidenceCloseFocus({ fromDock: false, lost: true, opener: true, askOpen: true })).toBe("composer");
    expect(evidenceCloseFocus({ fromDock: false, lost: true, opener: true, askOpen: false })).toBe("main");
  });

  it("moves into the dock with ] from the page and back from the dock, and only says so when nothing is open", () => {
    expect(dockKey({ open: false, inDock: false, back: false })).toBe("say");
    expect(dockKey({ open: true, inDock: false, back: false })).toBe("into");
    expect(dockKey({ open: true, inDock: true, back: true })).toBe("back");
    // Focus started in the dock: the first press does nothing.
    expect(dockKey({ open: true, inDock: true, back: false })).toBe("none");
  });
});

describe("the rail beside the dock (D-198, DESIGN.md rule 5)", () => {
  it("folds while the dock would leave the page under 640 px", () => {
    // 1,280 with the dock at 560 left the page 495 px beside an expanded rail.
    expect(railFolds({ windowPx: 1280, dockPx: 560, docked: true, full: false })).toBe(true);
    expect(railFolds({ windowPx: 1440, dockPx: 400, docked: true, full: false })).toBe(false);
    expect(railFolds({ windowPx: 1440, dockPx: 560, docked: true, full: false })).toBe(false);
    expect(railFolds({ windowPx: 1366, dockPx: 560, docked: true, full: false })).toBe(true);
  });

  it("counts the work panel's inset (D-206): 216 + 10 + 560 + 640 is the last width that keeps the rail", () => {
    expect(railFolds({ windowPx: 1426, dockPx: 560, docked: true, full: false })).toBe(false);
    expect(railFolds({ windowPx: 1425, dockPx: 560, docked: true, full: false })).toBe(true);
  });

  it("leaves the rail alone with the dock closed or at full size", () => {
    expect(railFolds({ windowPx: 1280, dockPx: 560, docked: false, full: false })).toBe(false);
    expect(railFolds({ windowPx: 1280, dockPx: 560, docked: true, full: true })).toBe(false);
  });
});
