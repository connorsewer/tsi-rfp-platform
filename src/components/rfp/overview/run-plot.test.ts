import { describe, expect, it } from "vitest";
import { spread } from "./run-plot";

describe("spread (the run chart's line-end labels)", () => {
  it("keeps labels at their place when they have room", () => {
    expect(spread([10, 60], 16, 100)).toEqual([10, 60]);
  });
  it("pushes close labels apart in their order and keeps them inside the plot", () => {
    expect(spread([50, 45], 16, 100)).toEqual([61, 45]);
    expect(spread([98, 99, 100], 16, 100)).toEqual([68, 84, 100]);
  });
});
