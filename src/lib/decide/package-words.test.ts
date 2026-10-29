import { describe, expect, it } from "vitest";
import { packageDaysLeft } from "./package-words";

describe("packageDaysLeft", () => {
  it("dates the package's count, so it never reads as today's", () => {
    expect(packageDaysLeft(30, "2026-09-21T15:00:00Z", "America/Chicago")).toBe("On Sep 21: 30 days to the deadline");
    expect(packageDaysLeft(1, "2026-09-21T15:00:00Z", "America/Chicago")).toBe("On Sep 21: 1 day to the deadline");
  });
});
