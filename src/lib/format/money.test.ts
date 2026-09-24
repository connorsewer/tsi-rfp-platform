import { describe, expect, it } from "vitest";
import { usd, usdCompact, usdFine, usdGrouped } from "./money";

describe("usd", () => {
  it("prints two decimals by default, no grouping", () => {
    expect(usd(0)).toBe("$0.00");
    expect(usd(1.5)).toBe("$1.50");
    expect(usd(0.034)).toBe("$0.03");
    expect(usd(1234.5)).toBe("$1234.50");
  });

  it("takes other precisions", () => {
    expect(usd(0.01234, 4)).toBe("$0.0123");
    expect(usd(0.0456, 3)).toBe("$0.046");
  });
});

describe("usdFine", () => {
  it("shows a tenth of a cent under a cent, cents from a cent up", () => {
    expect(usdFine(0.004)).toBe("$0.004");
    expect(usdFine(0)).toBe("$0.000");
    expect(usdFine(0.01)).toBe("$0.01");
    expect(usdFine(0.256)).toBe("$0.26");
  });
});

describe("usdGrouped", () => {
  it("groups en-US with up to two decimals and no trailing zeros", () => {
    expect(usdGrouped(40)).toBe("$40");
    expect(usdGrouped(1250.5)).toBe("$1,250.5");
    expect(usdGrouped(0.125)).toBe("$0.13");
    expect(usdGrouped(250000)).toBe("$250,000");
  });
});

describe("usdCompact", () => {
  it("rounds estimated values to M, K or whole dollars", () => {
    expect(usdCompact(48_600_000)).toBe("$49M");
    expect(usdCompact(4_860_000)).toBe("$4.9M");
    expect(usdCompact(1_000_000)).toBe("$1.0M");
    expect(usdCompact(950_000)).toBe("$950K");
    expect(usdCompact(10_000)).toBe("$10K");
    expect(usdCompact(9_999)).toBe("$9,999");
    expect(usdCompact(1_200.4)).toBe("$1,200");
    expect(usdCompact(0)).toBe("$0");
  });
});
