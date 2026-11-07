import { describe, expect, it } from "vitest";
import { nextFit, type ToolbarFit } from "./list-toolbar";

// D-305, D-400: the list toolbar's steps when its one row runs past its edge.
const UNFIT: ToolbarFit = { need: null, stack: null };
const at = (width: number, content: number, across = true, narrow = false) => ({ width, content, across, narrow });

describe("nextFit", () => {
  it("leaves a row that fits alone", () => {
    expect(nextFit(UNFIT, at(1200, 1100))).toBe(UNFIT);
  });

  it("first sends the acts to More, keeping the width the whole row needed", () => {
    expect(nextFit(UNFIT, at(1000, 1300))).toEqual({ need: 1300, stack: null });
  });

  it("then takes two rows when the row still does not fit with the acts in More", () => {
    expect(nextFit({ need: 1300, stack: null }, at(998, 1068))).toEqual({ need: 1300, stack: 1068 });
  });

  it("stays two rows, with the acts in More, until the bar is as wide as the one row needed", () => {
    const stacked = { need: 1300, stack: 1068 };
    expect(nextFit(stacked, at(1060, 400, false))).toBe(stacked);
    expect(nextFit(stacked, at(1068, 400, false))).toEqual({ need: 1300, stack: null });
  });

  it("at a phone's or tablet's width forgets being stacked, since the bar has two rows there by its own rule", () => {
    expect(nextFit({ need: 1300, stack: 1068 }, at(358, 374, false, true))).toEqual(UNFIT);
  });

  it("brings the acts back only at their own width, never at the width that sent them", () => {
    expect(nextFit({ need: 1300, stack: null }, at(1200, 1150))).toEqual({ need: 1300, stack: null });
    expect(nextFit({ need: 1300, stack: null }, at(1300, 1150))).toEqual(UNFIT);
  });

  it("below a tablet's width keeps the bar's own two rows and forgets the wide widths", () => {
    expect(nextFit({ need: 1300, stack: null }, at(600, 600, false, true))).toEqual(UNFIT);
  });
});
