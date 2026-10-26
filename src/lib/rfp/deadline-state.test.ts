import { describe, expect, it } from "vitest";
import { deadlineState } from "./deadline-state";

const now = new Date("2026-10-24T17:00:00Z");

describe("deadlineState (D-288, D-290)", () => {
  it("is null with no deadline", () => {
    expect(deadlineState(null, null, now)).toBeNull();
  });
  it("reads late in whole days on the deadline's clock", () => {
    expect(deadlineState("2026-10-22T20:00:00Z", "America/Chicago", now)).toEqual({ kind: "late", days: -2, words: "Late 2 days" });
    expect(deadlineState("2026-10-23T20:00:00Z", "America/Chicago", now)?.words).toBe("Late 1 day");
  });
  it("is late on the day itself once the moment has gone by", () => {
    expect(deadlineState("2026-10-24T15:00:00Z", "America/Chicago", now)).toEqual({ kind: "late", days: 0, words: "Late today" });
    expect(deadlineState("2026-10-24T22:00:00Z", "America/Chicago", now)).toEqual({ kind: "soon", days: 0, words: "Due today" });
  });
  it("is soon within seven days and later past that", () => {
    expect(deadlineState("2026-10-25T20:00:00Z", "America/Chicago", now)).toEqual({ kind: "soon", days: 1, words: "Due in 1 day" });
    expect(deadlineState("2026-10-31T20:00:00Z", "America/Chicago", now)?.kind).toBe("soon");
    expect(deadlineState("2026-11-16T20:00:00Z", "America/Chicago", now)).toEqual({ kind: "later", days: 23, words: "Due in 23 days" });
  });
});
