import { describe, expect, it } from "vitest";
import { needsHeading } from "./tab-counts";

describe("needsHeading (D-581, E-43)", () => {
  it("names what Start counts, never 'things need you'", () => {
    expect(needsHeading({ unsure: 0, gates: 33, buyer: 0, total: 33 })).toBe("33 requirements to check.");
    expect(needsHeading({ unsure: 1, gates: 0, buyer: 0, total: 1 })).toBe("1 unsure row to check.");
    expect(needsHeading({ unsure: 0, gates: 0, buyer: 2, total: 2 })).toBe("2 buyer questions to send.");
    expect(needsHeading({ unsure: 2, gates: 31, buyer: 1, total: 34 })).toBe("34 to check: 31 requirements, 2 unsure rows, 1 buyer question.");
    expect(needsHeading({ unsure: 0, gates: 0, buyer: 0, total: 0 })).toBe("Nothing on Start needs you now.");
  });
});
