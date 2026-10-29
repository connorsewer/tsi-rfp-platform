import { describe, expect, it } from "vitest";
import { dayAfter, dueAtFor, dueRefusal, dueWords, usualDueAt } from "./due-choice";

// Mon Oct 26 2026, 9:10 AM Central.
const now = new Date("2026-10-26T14:10:00Z");

describe("D-300 due choice", () => {
  it("counts calendar days from today on the team's clock", () => {
    expect(dayAfter(1, now, "America/Chicago")).toBe("2026-10-27");
    expect(dayAfter(3, now, "America/Chicago")).toBe("2026-10-29");
    // Late evening Central is already tomorrow in UTC; the day still turns over in Central.
    expect(dayAfter(1, new Date("2026-10-27T03:30:00Z"), "America/Chicago")).toBe("2026-10-27");
  });

  it("ends the day on TSI's clock, the same as a moved due date", () => {
    expect(dueAtFor("2026-10-27")).toBe("2026-10-28T03:59:00.000Z");
    expect(usualDueAt(3, now)).toBe(dueAtFor(dayAfter(3, now)));
  });

  it("says the moment once, with its zone", () => {
    expect(dueWords(dueAtFor("2026-10-27"))).toBe("the end of Tue, Oct 27, Eastern time");
    // A due with a time of its own, set before D-300.
    expect(dueWords("2026-10-27T18:10:00Z", "America/Chicago")).toBe("Tue, Oct 27, 1:10 PM Central time");
  });

  it("refuses a day before today or not a day", () => {
    expect(dueRefusal("2026-10-25", now)).toBe("Pick today or a later day.");
    expect(dueRefusal("2026-10-26", now)).toBeNull();
    expect(dueRefusal("soon", now)).toBe("Choose a due date.");
    expect(dueRefusal("2026-02-31", now)).toBe("Choose a due date.");
    // 11:30 PM Central is already past the end of that day on TSI's clock.
    expect(dueRefusal("2026-10-26", new Date("2026-10-27T04:30:00Z"))).toBe("Pick today or a later day.");
    expect(dueRefusal("2026-10-27", new Date("2026-10-27T04:30:00Z"))).toBeNull();
  });
});
