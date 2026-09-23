import { describe, expect, it } from "vitest";
import { formatDeadlineTime } from "./dates";

describe("formatDeadlineTime", () => {
  const source = "2026-10-22T14:00:00-06:00";

  it("reads the wall time and offset the source carried", () => {
    expect(formatDeadlineTime("2026-10-22T20:00:00.000Z", null, source)).toBe("Oct 22, 2:00 PM UTC−6");
  });

  it("keeps the offset when an addendum moved only the day", () => {
    expect(formatDeadlineTime("2026-10-29T20:00:00.000Z", null, source)).toBe("Oct 29, 2:00 PM UTC−6");
  });

  it("says UTC when the time of day no longer matches the source", () => {
    expect(formatDeadlineTime("2026-10-29T17:00:00.000Z", null, source)).toBe("Oct 29, 5:00 PM UTC");
  });
});
