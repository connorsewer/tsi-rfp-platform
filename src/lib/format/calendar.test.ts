import { describe, expect, it } from "vitest";
import { addDays, addMonths, clampDay, dayLabel, isIsoDay, monthGrid, monthTitle, outOfRange, todayIn } from "./calendar";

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
    expect(monthTitle("2026-10-19")).toBe("October 2026");
    expect(todayIn("America/Chicago", new Date("2026-10-10T03:00:00Z"))).toBe("2026-10-09");
  });
});
