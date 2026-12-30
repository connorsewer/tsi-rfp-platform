import { describe, expect, it, vi } from "vitest";
import { deadlineState } from "@/lib/rfp/deadline-state";
import { formatDateTime, formatDeadline, formatDeadlineTime } from "@/lib/rfp/dates";
import { calendarDaysBetween, dayInZone, daysLeft, endOfDayOrNull, instantOrNull, readInstant, validZone, zonedWallToUtc } from "./zone";

describe("zones (D-052)", () => {
  it("names the IANA zone behind a buyer's label, and refuses labels it can't trust", () => {
    expect(validZone("America/Regina")).toBe("America/Regina");
    expect(validZone("CST")).toBe("America/Chicago");
    expect(validZone("Eastern Time")).toBe("America/New_York");
    expect(validZone("pt")).toBe("America/Los_Angeles");
    expect(validZone("IST")).toBeNull();
    expect(validZone("Mars/Olympus")).toBeNull();
    expect(validZone("")).toBeNull();
    // A place outranks the zone word; asides and "local time" don't hide the zone word.
    expect(validZone("Central Standard Time (Regina local time)")).toBe("America/Regina");
    expect(validZone("Mountain Time (Calgary)")).toBe("America/Edmonton");
    expect(validZone("Central Time (CT)")).toBe("America/Chicago");
    expect(validZone("Eastern Time, local time")).toBe("America/New_York");
    expect(validZone("local time")).toBeNull();
    expect(validZone("America/Chicago")).toBe("America/Chicago");
  });

  it("turns a wall clock into the right instant on either side of a daylight change", () => {
    expect(zonedWallToUtc("2026-10-15", "23:59", "America/New_York").toISOString()).toBe("2026-10-16T03:59:00.000Z");
    expect(zonedWallToUtc("2026-12-15", "23:59", "America/New_York").toISOString()).toBe("2026-12-16T04:59:00.000Z");
    expect(zonedWallToUtc("2026-10-03", "14:00", "America/Chicago").toISOString()).toBe("2026-10-03T19:00:00.000Z");
    expect(zonedWallToUtc("2026-10-03", "14:00", "America/Regina").toISOString()).toBe("2026-10-03T20:00:00.000Z");
    // The fall repeat takes the first reading, 1:30 AM daylight time.
    expect(zonedWallToUtc("2026-11-01", "01:30", "America/New_York").toISOString()).toBe("2026-11-01T05:30:00.000Z");
  });

  it("accepts only a whole, real date and time", () => {
    expect(instantOrNull("2026-10-03 14:00 CST")).toBeNull();
    expect(instantOrNull("2026-10-03T25:99")).toBeNull();
    expect(instantOrNull("2026-02-30T10:00")).toBeNull();
    expect(instantOrNull("2026-10-03T14:00:00-06:00")).toBe("2026-10-03T20:00:00.000Z");
    expect(instantOrNull("2026-10-03T14:00-0500")).toBe("2026-10-03T19:00:00.000Z");
    expect(instantOrNull("2026-10-03T19:00:00.000Z")).toBe("2026-10-03T19:00:00.000Z");
    // No offset: the RFP's zone, else TSI's.
    expect(instantOrNull("2026-10-03 14:00", "America/Chicago")).toBe("2026-10-03T19:00:00.000Z");
    expect(instantOrNull("2026-10-03 14:00", "CST")).toBe("2026-10-03T19:00:00.000Z");
    expect(instantOrNull("2026-10-03 14:00")).toBe("2026-10-03T18:00:00.000Z");
  });

  it("reads a stored day without letting it slip", () => {
    expect(dayInZone(readInstant("2026-10-15")!, "America/Los_Angeles")).toBe("2026-10-15");
    expect(readInstant("not a date")).toBeNull();
  });

  it("moves by calendar days, so the 23- and 25-hour days of a daylight change are each one day", () => {
    // Monday 9 March 2026, 12:30 am in Chicago, after the 23-hour Sunday.
    expect(dayInZone(new Date("2026-03-09T05:30:00Z"), "America/Chicago", -1)).toBe("2026-03-08");
    // Sunday 1 November 2026, 12:30 am in Chicago, before the 25-hour day ends.
    expect(dayInZone(new Date("2026-11-01T05:30:00Z"), "America/Chicago", 1)).toBe("2026-11-02");
    expect(dayInZone(new Date("2026-12-31T18:00:00Z"), "America/Chicago", 1)).toBe("2027-01-01");
  });

  it("makes a picked review date the end of that day on TSI's clock", () => {
    expect(endOfDayOrNull("2026-10-01")).toBe("2026-10-02T03:59:00.000Z");
    expect(endOfDayOrNull("2026-13-01")).toBeNull();
    expect(endOfDayOrNull("tomorrow")).toBeNull();
    expect(endOfDayOrNull("")).toBeNull();
  });
});

describe("deadline display and countdowns", () => {
  const LATE_OCT_15 = "2026-10-16T03:59:00.000Z"; // 11:59 PM Eastern, October 15

  it("shows the deadline's own day, not UTC's", () => {
    expect(formatDeadline(LATE_OCT_15, null)).toBe("Oct 15, 2026");
    expect(formatDeadline(LATE_OCT_15, "America/New_York")).toBe("Oct 15, 2026 EDT");
    // The zone as people say it, never its id; a label no clock reads stays as written.
    expect(formatDeadline(LATE_OCT_15, "America/Los_Angeles")).toBe("Oct 15, 2026 PDT");
    expect(formatDeadline(LATE_OCT_15, "local time")).toBe("Oct 15, 2026 local time");
    // A zone with no name of its own says its offset, and wraps as one word.
    expect(formatDeadline(LATE_OCT_15, "America/Argentina/Buenos_Aires")).toBe("Oct 16, 2026 GMT\u20113");
    // No zone named: the team's clock, Central by default (D-164).
    expect(formatDeadlineTime(LATE_OCT_15, null)).toBe("Oct 15, 10:59 PM Central time");
    expect(formatDeadlineTime("2026-10-03T19:00:00.000Z", "CST")).toBe("Oct 3, 2:00 PM Central time");
    expect(formatDeadlineTime("2026-10-03T19:00:00.000Z", "local time")).toBe("Oct 3, 2:00 PM Central time, given as local time");
    // D-359: one way to write a moment; the year only when it is not this year.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-02T12:00:00Z"));
    try {
      expect(formatDateTime(LATE_OCT_15)).toBe("Oct 15, 10:59 PM Central time");
      expect(formatDateTime(LATE_OCT_15, "America/New_York")).toBe("Oct 15, 11:59 PM Eastern time");
      vi.setSystemTime(new Date("2027-01-05T12:00:00Z"));
      expect(formatDateTime(LATE_OCT_15)).toBe("Oct 15, 2026, 10:59 PM Central time");
    } finally {
      vi.useRealTimers();
    }
  });

  it("counts calendar days on the deadline's clock", () => {
    // 7:00 PM Eastern on the day: due today, not "in 1 day".
    expect(deadlineState(LATE_OCT_15, null, new Date("2026-10-15T23:00:00.000Z"))?.words).toBe("Due today");
    // 8:00 PM the night before a 1:00 AM deadline: tomorrow, 5 hours out.
    expect(deadlineState("2026-10-16T05:00:00.000Z", null, new Date("2026-10-16T00:00:00.000Z"))?.words).toBe("Due in 1 day");
    // 12 hours after a 9:00 AM deadline, same day: late, not "Due today" (D-332: one word for late).
    expect(deadlineState("2026-10-15T13:00:00.000Z", null, new Date("2026-10-16T01:00:00.000Z"))?.words).toBe("Late today");
    expect(deadlineState("2026-10-15T13:00:00.000Z", null, new Date("2026-10-17T01:00:00.000Z"))?.words).toBe("Late 1 day");
    expect(daysLeft(LATE_OCT_15, new Date("2026-10-13T12:00:00.000Z"), "America/Los_Angeles")).toBe(2);
    expect(calendarDaysBetween(new Date("2026-10-15T12:00:00Z"), new Date("2026-10-15T12:00:00Z"), "UTC")).toBe(0);
  });
});
