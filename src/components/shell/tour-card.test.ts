import { describe, expect, it } from "vitest";
import { placeCard } from "./tour-card";

const card = { width: 340, height: 200 };
const desk = { width: 1440, height: 900 };

describe("tour card placement", () => {
  it("sits under a stage tab, lined up with it", () => {
    expect(placeCard({ top: 100, left: 400, width: 120, height: 40 }, card, desk)).toEqual({ top: 152, left: 400 });
  });

  it("goes beside a tall anchor like the queue, never over the act bar", () => {
    const pos = placeCard({ top: 60, left: 224, width: 420, height: 800 }, card, desk);
    expect(pos).toEqual({ top: 60, left: 656 });
    expect(pos.top + card.height).toBeLessThanOrEqual(desk.height - 72);
  });

  it("docks out of the way when there is nothing to point at", () => {
    expect(placeCard(null, card, desk)).toEqual({ top: 628, left: 16 });
    expect(placeCard(null, { width: 343, height: 220 }, { width: 375, height: 700 })).toEqual({ top: 56, left: 16 });
  });
});
