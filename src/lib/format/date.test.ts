import { describe, expect, it } from "vitest";
import { monthDay, monthDayTime, monthDayYear, plannedDate, plannedDay, plannedLateDays, plannedOverdue, timeOfDay, weekdayMonthDay } from "./date";

// 03:30 UTC on Sep 25 is still the evening of Sep 24 on the team's clock (Chicago by default, CDT, UTC-5; D-164).
const LATE = "2026-09-25T03:30:00Z";
const WINTER = "2026-01-15T17:05:00Z"; // 11:05 AM CST, UTC-6
// Newer ICU puts a narrow no-break space before AM/PM; compare the words, not the space.
const plain = (s: string) => s.replace(/\u202f/g, " ");

describe("team-clock date formats", () => {
  it("reads the day on the team's clock, not the server's", () => {
    expect(monthDay(LATE)).toBe("Sep 24");
    expect(weekdayMonthDay(LATE)).toBe("Thu, Sep 24");
    expect(monthDayYear(LATE)).toBe("Sep 24, 2026");
  });

  it("prints times on the team's clock across daylight time", () => {
    expect(plain(timeOfDay(LATE))).toBe("10:30 PM");
    expect(plain(monthDayTime(LATE))).toBe("Sep 24, 10:30 PM");
    expect(plain(timeOfDay(WINTER))).toBe("11:05 AM");
    expect(plain(monthDayTime(WINTER))).toBe("Jan 15, 11:05 AM");
  });

  it("matches the inline calls it replaced", () => {
    const zone = "America/Chicago";
    for (const iso of [LATE, WINTER, "2026-03-08T07:30:00Z", "2026-11-01T05:59:00Z"]) {
      const d = new Date(iso);
      expect(monthDay(iso)).toBe(d.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: zone }));
      expect(weekdayMonthDay(iso)).toBe(d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: zone }));
      expect(monthDayYear(iso)).toBe(d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: zone }));
      expect(monthDayTime(iso)).toBe(d.toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: zone }));
      expect(timeOfDay(iso)).toBe(d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: zone }));
    }
  });
});

describe("plannedDay", () => {
  it("keeps a bare planned day on its own date and reads instants on the team's clock", () => {
    expect(plannedDay("2026-11-10")).toBe("Nov 10");
    expect(plannedDay("2026-11-10T00:00:00.000Z")).toBe("Nov 10");
    expect(plannedDay(LATE)).toBe("Sep 24");
  });
});

describe("plannedDate", () => {
  it("opens a date picker on the day plannedDay shows", () => {
    expect(plannedDate("2026-11-10")).toBe("2026-11-10");
    expect(plannedDate("2026-11-10T00:00:00.000Z")).toBe("2026-11-10");
    expect(plannedDate(LATE)).toBe("2026-09-24");
    expect(plannedDate("not a date")).toBe("");
  });
});

describe("plannedOverdue", () => {
  const zone = "America/Chicago";
  it("keeps a bare day due through that whole day on the team's clock", () => {
    // 7:30 pm Central on Oct 22 is already Oct 23 in UTC.
    expect(plannedOverdue("2026-10-23", new Date("2026-10-23T00:30:00Z"), zone)).toBe(false);
    expect(plannedOverdue("2026-10-23T00:00:00Z", new Date("2026-10-23T22:00:00Z"), zone)).toBe(false);
    expect(plannedOverdue("2026-10-23", new Date("2026-10-24T05:30:00Z"), zone)).toBe(true);
  });
  it("passes a real instant at that instant", () => {
    expect(plannedOverdue("2026-10-23T15:00:00Z", new Date("2026-10-23T14:59:00Z"), zone)).toBe(false);
    expect(plannedOverdue("2026-10-23T15:00:00Z", new Date("2026-10-23T15:01:00Z"), zone)).toBe(true);
  });
  it("never calls an unreadable date overdue", () => {
    expect(plannedOverdue("soon", new Date("2026-10-23T15:01:00Z"), zone)).toBe(false);
  });
});

describe("plannedLateDays (D-332)", () => {
  const zone = "America/Chicago";
  it("counts whole team days past a planned day, and nothing before it has gone by", () => {
    expect(plannedLateDays("2026-10-23", new Date("2026-10-23T22:00:00Z"), zone)).toBeNull();
    expect(plannedLateDays("2026-10-23", new Date("2026-10-24T15:00:00Z"), zone)).toBe(1);
    expect(plannedLateDays("2026-10-23", new Date("2026-10-30T15:00:00Z"), zone)).toBe(7);
  });
  it("is late today once a real instant on the day has gone by", () => {
    expect(plannedLateDays("2026-10-23T15:00:00Z", new Date("2026-10-23T16:00:00Z"), zone)).toBe(0);
  });
});

describe("a bare calendar day", () => {
  it("reads as that day in every zone, never the day before", () => {
    expect(monthDay("2026-11-12", "America/New_York")).toBe("Nov 12");
    expect(weekdayMonthDay("2026-11-12", "America/Los_Angeles")).toBe("Thu, Nov 12");
    expect(monthDayYear("2026-11-12", "America/Chicago")).toBe("Nov 12, 2026");
    expect(monthDay("2026-11-12T03:00:00Z", "America/New_York")).toBe("Nov 11");
  });
});
