import { describe, expect, it } from "vitest";
import { asksLive, deadlineState, dueWithin, intakeDueAt, lateWords, stepLateWords } from "./deadline-state";
import { isPersonsOwn } from "./mine";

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

describe("late and due, one way (D-332)", () => {
  it("says late one way, with a singular day", () => {
    expect(lateWords(0)).toBe("Late today");
    expect(lateWords(-1)).toBe("Late 1 day");
    expect(lateWords(-7)).toBe("Late 7 days");
  });
  it("is due today, not late today, until the due time on the day has gone by (11:59 PM Eastern, D-164)", () => {
    const due = "2026-10-25T03:59:00Z"; // Oct 24, 11:59 PM Eastern
    expect(deadlineState(due, "America/New_York", new Date("2026-10-24T22:00:00Z"))?.words).toBe("Due today");
    expect(deadlineState(due, "America/New_York", new Date("2026-10-25T03:59:30Z"))?.words).toBe("Late today");
  });
  it("never counts a late deadline as due soon", () => {
    expect(dueWithin("2026-10-24T15:00:00Z", null, now, 72)).toBe(false);
    expect(dueWithin("2026-10-26T15:00:00Z", null, now, 72)).toBe(true);
    expect(dueWithin("2026-10-29T15:00:00Z", null, now, 72)).toBe(false);
    expect(dueWithin(null, null, now, 72)).toBe(false);
  });
  it("keeps expert questions live only while the RFP is open and before its deadline", () => {
    expect(asksLive({ lifecycle_state: "drafting", submission_deadline: "2026-10-30T15:00:00Z" }, now)).toBe(true);
    expect(asksLive({ lifecycle_state: "drafting", submission_deadline: null }, now)).toBe(true);
    expect(asksLive({ lifecycle_state: "drafting", submission_deadline: "2026-10-22T15:00:00Z" }, now)).toBe(false);
    expect(asksLive({ lifecycle_state: "awaiting_outcome", submission_deadline: "2026-10-30T15:00:00Z" }, now)).toBe(false);
  });
});

describe("a step's own lateness, one way (D-355)", () => {
  it("reads late once the step's moment has gone by, as Today does, and nothing before", () => {
    expect(stepLateWords("2026-09-16T17:00:00Z", now)).toBe("Late 38 days");
    expect(stepLateWords("2026-10-24T15:00:00Z", now)).toBe("Late today");
    expect(stepLateWords("2026-10-24T22:00:00Z", now)).toBeNull();
    expect(stepLateWords(null, now)).toBeNull();
  });
  it("gives intake work two days from arrival", () => {
    expect(intakeDueAt("2026-09-20T14:00:00.000Z")).toBe("2026-09-22T14:00:00.000Z");
    expect(stepLateWords(intakeDueAt("2026-09-20T14:00:00.000Z"), now)).toBe("Late 32 days");
  });
  it("calls an RFP the person's own on its team or when an act of theirs waits on them", () => {
    const rfp = { opportunity_owner_id: null, rfp_lead_id: "neil.brooks", proposal_writer_ids: ["joanna.reyes"] };
    expect(isPersonsOwn(rfp, ["joanna.reyes"], false)).toBe(true);
    expect(isPersonsOwn(rfp, ["nikki.parker"], false)).toBe(false);
    expect(isPersonsOwn(rfp, ["nikki.parker"], true)).toBe(true);
  });
});
