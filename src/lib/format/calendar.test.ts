import { describe, expect, it } from "vitest";
import { addDays, addMonths, clampDay, dayLabel, isIsoDay, shortDayLabel, monthGrid, monthTitle, outOfRange, parseTypedDay, todayIn } from "./calendar";

describe("calendar days", () => {
  it("validates real days only", () => {
    expect(isIsoDay("2026-10-19")).toBe(true);
    expect(isIsoDay("2026-02-30")).toBe(false);
    expect(isIsoDay("10/19/2026")).toBe(false);
    expect(isIsoDay("")).toBe(false);
  });

  it("moves by days across months, years and the daylight-saving change", () => {
    expect(addDays("2026-10-31", 1)).toBe("2026-11-01");
    expect(addDays("2026-11-01", 1)).toBe("2026-11-02");
    expect(addDays("2027-01-01", -1)).toBe("2026-12-31");
  });

  it("moves by months onto the month's last day when the day doesn't exist", () => {
    expect(addMonths("2026-01-31", 1)).toBe("2026-02-28");
    expect(addMonths("2028-01-31", 1)).toBe("2028-02-29");
    expect(addMonths("2026-12-15", 1)).toBe("2027-01-15");
    expect(addMonths("2026-03-31", -1)).toBe("2026-02-28");
    expect(addMonths("2026-10-19", -12)).toBe("2025-10-19");
  });

  it("lays out six Sunday-first weeks around the month", () => {
    const grid = monthGrid("2026-10-19");
    expect(grid).toHaveLength(42);
    expect(grid[0]).toBe("2026-09-27");
    expect(grid[4]).toBe("2026-10-01");
    expect(grid[41]).toBe("2026-11-07");
  });

  it("keeps a day inside min and max", () => {
    expect(clampDay("2026-10-01", "2026-10-09", null)).toBe("2026-10-09");
    expect(clampDay("2026-12-01", null, "2026-11-30")).toBe("2026-11-30");
    expect(outOfRange("2026-10-08", "2026-10-09")).toBe(true);
    expect(outOfRange("2026-10-09", "2026-10-09", "2026-10-09")).toBe(false);
  });

  it("names days without a zone shifting them", () => {
    expect(dayLabel("2026-10-19")).toBe("Mon, Oct 19, 2026");
    expect(shortDayLabel("2026-10-19")).toBe("Oct 19, 2026");
    expect(monthTitle("2026-10-19")).toBe("October 2026");
    expect(todayIn("America/Chicago", new Date("2026-10-10T03:00:00Z"))).toBe("2026-10-09");
  });
});

describe("a typed day", () => {
  const today = "2026-10-09";
  it("reads the ISO day the old date field took", () => {
    expect(parseTypedDay("2026-11-17", today)).toBe("2026-11-17");
    expect(parseTypedDay(" 2026-11-17 ", today)).toBe("2026-11-17");
    expect(parseTypedDay("2026-02-30", today)).toBeNull();
  });
  it("reads a month by name, with or without a year", () => {
    expect(parseTypedDay("Nov 17", today)).toBe("2026-11-17");
    expect(parseTypedDay("november 17, 2027", today)).toBe("2027-11-17");
    expect(parseTypedDay("17 Nov", today)).toBe("2026-11-17");
    expect(parseTypedDay("Sept 3", today)).toBe("2026-09-03");
    expect(parseTypedDay("Sep. 3", today)).toBe("2026-09-03");
  });
  it("reads US month/day", () => {
    expect(parseTypedDay("11/17", today)).toBe("2026-11-17");
    expect(parseTypedDay("11/17/2026", today)).toBe("2026-11-17");
    expect(parseTypedDay("11/17/27", today)).toBe("2027-11-17");
  });
  it("takes the nearest such day when no year is typed", () => {
    expect(parseTypedDay("Jan 5", "2026-12-20")).toBe("2027-01-05");
    expect(parseTypedDay("Dec 28", "2027-01-03")).toBe("2026-12-28");
    expect(parseTypedDay("Feb 29", "2027-06-01")).toBe("2028-02-29");
  });
  it("refuses what isn't a day", () => {
    for (const bad of ["", "soon", "13/1", "Nov 31", "Novx 3", "no 3", "2026-13-01"]) expect(parseTypedDay(bad, today)).toBeNull();
  });
});
