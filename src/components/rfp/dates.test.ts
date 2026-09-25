import { describe, expect, it } from "vitest";
import { formatDeadlineTime, tsiDeadlineTime } from "./dates";

describe("formatDeadlineTime", () => {
  const source = "2026-10-22T14:00:00-06:00";

  it("reads the wall time and offset the source carried", () => {
    expect(formatDeadlineTime("2026-10-22T20:00:00.000Z", null, source)).toBe("Oct 22, 2:00 PM UTC−6");
  });

  it("keeps the offset when an addendum moved only the day", () => {
    expect(formatDeadlineTime("2026-10-29T20:00:00.000Z", null, source)).toBe("Oct 29, 2:00 PM UTC−6");
  });

  it("says TSI's zone when the time of day no longer matches the source (D-052)", () => {
    expect(formatDeadlineTime("2026-10-29T17:00:00.000Z", null, source)).toBe("Oct 29, 1:00 PM EDT");
  });
});

describe("tsiDeadlineTime", () => {
  it("gives TSI's clock when the buyer's reads a different hour (audit U3-08)", () => {
    expect(tsiDeadlineTime("2026-10-22T20:00:00.000Z", null, "2026-10-22T14:00:00-06:00")).toBe("4:00 PM EDT");
  });
  it("stays quiet when the deadline is already on TSI's clock", () => {
    expect(tsiDeadlineTime("2026-10-29T17:00:00.000Z", null, "2026-10-22T14:00:00-06:00")).toBeNull();
    expect(tsiDeadlineTime("2026-10-29T17:00:00.000Z", "America/New_York")).toBeNull();
    expect(tsiDeadlineTime(null, null)).toBeNull();
  });
});
