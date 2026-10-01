import { describe, expect, it } from "vitest";
import { monthDay, monthDayTime, monthDayYear, plannedDate, plannedDay, timeOfDay, weekdayMonthDay } from "./date";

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

describe("plannedDay (audit CS-10)", () => {
  it("keeps a bare planned day on its own date and reads instants on the team's clock", () => {
    expect(plannedDay("2026-11-10")).toBe("Nov 10");
    expect(plannedDay("2026-11-10T00:00:00.000Z")).toBe("Nov 10");
    expect(plannedDay(LATE)).toBe("Sep 24");
  });
});

describe("plannedDate (AE-2)", () => {
  it("opens a date picker on the day plannedDay shows", () => {
    expect(plannedDate("2026-11-10")).toBe("2026-11-10");
    expect(plannedDate("2026-11-10T00:00:00.000Z")).toBe("2026-11-10");
    expect(plannedDate(LATE)).toBe("2026-09-24");
    expect(plannedDate("not a date")).toBe("");
  });
});
