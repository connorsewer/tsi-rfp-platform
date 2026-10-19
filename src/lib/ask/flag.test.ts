import { describe, expect, it } from "vitest";
import { askActsOn, askBlocksOn, askMode, askModeLine, askOn } from "./flag";

describe("the Ask flag", () => {
  it("is off unless ASK=on, and stays off until CSP is enforced", () => {
    expect(askOn(undefined, "enforce")).toBe(false);
    expect(askOn("on", undefined)).toBe(false);
    expect(askOn("on", "report")).toBe(false);
    expect(askOn("true", "enforce")).toBe(false);
    expect(askOn("on", "enforce")).toBe(true);
  });

  it("lets Ask act only with ASK_ACTS=on on top of Ask itself", () => {
    expect(askActsOn(undefined, "on", "enforce")).toBe(false);
    expect(askActsOn("true", "on", "enforce")).toBe(false);
    expect(askActsOn("on", undefined, "enforce")).toBe(false);
    expect(askActsOn("on", "on", "report")).toBe(false);
    expect(askActsOn("on", "on", "enforce")).toBe(true);
  });

  it("shows tables only with ASK_BLOCKS=on on top of Ask itself, and not waiting on its acts", () => {
    expect(askBlocksOn(undefined, "on", "enforce")).toBe(false);
    expect(askBlocksOn("true", "on", "enforce")).toBe(false);
    expect(askBlocksOn("on", undefined, "enforce")).toBe(false);
    expect(askBlocksOn("on", "on", "report")).toBe(false);
    expect(askBlocksOn("on", "on", "enforce")).toBe(true);
    expect(askModeLine(askMode(undefined, "on", "enforce", undefined, "on"))).toContain("It shows the lists it reads as tables the app draws.");
    expect(askModeLine(askMode("on", "on", "enforce", undefined, undefined))).toContain("Its tables come on when whoever runs the server switches them on.");
    expect(askModeLine(askMode(undefined, undefined, undefined, undefined, "on"))).toBe("Ask is off on this site. Whoever runs the server turns it on.");
  });

  it("names what Ask does on Settings › System, and the switch for the next thing", () => {
    expect(askMode(undefined, undefined, undefined, undefined)).toEqual({ mode: "off", marked: "run", blocks: false });
    expect(askModeLine(askMode(undefined, "on", undefined))).toBe("Ask is off on this site. Whoever runs the server turns it on.");
    expect(askMode("on", "on", "enforce").mode).toBe("acts");
    // ASK_ACTS alone turns nothing on.
    expect(askMode("on", undefined, "enforce").mode).toBe("off");
    expect(askModeLine(askMode(undefined, "on", "enforce"))).toContain("changes nothing. Its changes come on when whoever runs the server switches Ask changes on.");
    expect(askModeLine(askMode("on", "on", "enforce", undefined))).toContain("its changes still run, and each says so on the record");
    expect(askModeLine(askMode("on", "on", "enforce", "cards"))).toContain("every change goes on a card.");
  });
});
