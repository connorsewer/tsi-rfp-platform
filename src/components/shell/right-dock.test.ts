import { describe, expect, it } from "vitest";
import { shownTab } from "./right-dock";

describe("right dock", () => {
  it("shows the tab asked for while it is open, else the first open one", () => {
    const tab = (id: "evidence" | "ask") => ({ id, label: id, content: null });
    expect(shownTab([tab("evidence")], "ask")).toBe("evidence");
    expect(shownTab([tab("evidence"), tab("ask")], "ask")).toBe("ask");
    expect(shownTab([], "evidence")).toBe(null);
  });
});
