import { zoneWords } from "@/lib/format/date";
import { describe, expect, it, vi, beforeAll, afterAll } from "vitest";
import { formatDeadlineTime, tsiDeadlineTime } from "./dates";

// D-359: a moment shows its year only when it is not this year, so these words are read on a fixed clock.
beforeAll(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-02T12:00:00Z"));
});
afterAll(() => vi.useRealTimers());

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
  it("names a zone off the list by its region's clock, so one deadline reads as one clock", () => {
    // An RFP in Manitoba, seen from Chicago: the same clock, said once.
    expect(formatDeadlineTime("2026-10-22T18:00:00.000Z", "America/Winnipeg")).toBe("Oct 22, 1:00 PM Central time");
    expect(zoneWords("America/Toronto")).toBe("Eastern time");
    expect(zoneWords("America/Argentina/Buenos_Aires")).toMatch(/^GMT/);
  });

  it("says a moment with the zone as a name, and the year only when it is not this year", async () => {
    const { momentWords } = await import("@/lib/format/date");
    const now = new Date("2026-11-02T12:00:00Z");
    expect(momentWords("2026-09-22T04:54:00Z", "America/Chicago", now)).toBe("Sep 21, 11:54 PM Central time");
    expect(momentWords("2025-12-30T22:00:00Z", "America/Chicago", now)).toBe("Dec 30, 2025, 4:00 PM Central time");
    expect(momentWords("2026-09-22T04:54:00Z", "UTC", now)).toBe("Sep 22, 4:54 AM UTC");
  });

  it("writes Decision times with the zone as a name (X-30)", async () => {
    const { eventTime } = await import("@/lib/format/deadline");
    expect(eventTime("2026-09-22T04:47:00Z", "America/Chicago")).toMatch(/^Sep 21, (2026, )?11:47 PM Central time$/);
    expect(eventTime(null, "America/Chicago")).toBe("Not set");
  });
});
