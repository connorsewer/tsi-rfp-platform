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

  it("says the team's zone when the time of day no longer matches the source (D-052)", () => {
    expect(formatDeadlineTime("2026-10-29T17:00:00.000Z", null, source)).toBe("Oct 29, 12:00 PM Central time");
  });
});

describe("tsiDeadlineTime", () => {
  it("gives the team's clock when the buyer's reads a different hour", () => {
    expect(tsiDeadlineTime("2026-10-22T20:00:00.000Z", null, "2026-10-22T14:00:00-06:00")).toBe("3:00 PM Central time");
  });
  it("stays quiet when the deadline is already on the team's clock", () => {
    expect(tsiDeadlineTime("2026-10-29T17:00:00.000Z", null, "2026-10-22T14:00:00-06:00")).toBeNull();
    expect(tsiDeadlineTime("2026-10-29T17:00:00.000Z", "America/Chicago")).toBeNull();
    // An Eastern deadline, seen from Chicago, gets the viewer's own hour beside it (D-164).
    expect(tsiDeadlineTime("2026-10-29T17:00:00.000Z", "America/New_York")).toBe("12:00 PM Central time");
    expect(tsiDeadlineTime("2026-10-29T17:00:00.000Z", "America/New_York", null, "America/New_York")).toBeNull();
    expect(tsiDeadlineTime(null, null)).toBeNull();
  });
});

describe("one time format (D-359)", () => {
  it("says a moment with the zone as a name, and the year only when it is not this year", async () => {
    const { momentWords } = await import("@/lib/format/date");
    const now = new Date("2026-11-02T12:00:00Z");
    expect(momentWords("2026-09-22T04:54:00Z", "America/Chicago", now)).toBe("Sep 21, 11:54 PM Central time");
    expect(momentWords("2025-12-30T22:00:00Z", "America/Chicago", now)).toBe("Dec 30, 2025, 4:00 PM Central time");
    expect(momentWords("2026-09-22T04:54:00Z", "UTC", now)).toBe("Sep 22, 4:54 AM UTC");
  });
});
