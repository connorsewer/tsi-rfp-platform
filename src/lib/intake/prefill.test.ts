import { describe, expect, it } from "vitest";
import { dueFrom, intakePrefill, solicitationFrom } from "./prefill";

const ARRIVED = new Date("2026-09-20T15:00:00.000Z");

describe("solicitationFrom (AI plan 3.5)", () => {
  it.each([
    ["RFP 26-26 Collections Services – notice to bidders", "26-26"],
    ["Denver Health RFP No. 1190 accounts receivable outsourcing", "1190"],
    ["Solicitation #2026-044: third-party collections", "2026-044"],
    ["Bid number: ITB-7731 for billing services", "ITB-7731"],
  ])("reads %s", (text, want) => expect(solicitationFrom(text)).toBe(want));

  it("reads nothing when no number follows", () => {
    expect(solicitationFrom("Unity Health primary and secondary bad debt RFP – questionnaire attached")).toBeNull();
    expect(solicitationFrom("5 collections marketing trends you cannot ignore in 2026")).toBeNull();
  });
});

describe("dueFrom (AI plan 3.5)", () => {
  it.each([
    ["Proposals are due October 14, 2026 at 2:00 PM CT.", "2026-10-14"],
    ["Closing date: 14 October 2026.", "2026-10-14"],
    ["Responses due 10/14/2026 by noon.", "2026-10-14"],
    ["Deadline 2026-10-14.", "2026-10-14"],
    ["Submissions due Oct. 3.", "2026-10-03"],
  ])("reads %s", (text, want) => expect(dueFrom(text, ARRIVED)?.day).toBe(want));

  it("keeps the words it read the day from", () => {
    expect(dueFrom("Package posted. Proposals are due October 14, 2026 at 2 PM.", ARRIVED)?.said).toBe("Proposals are due October 14, 2026");
  });

  it("takes next year for a day with no year that has passed", () => {
    expect(dueFrom("Due January 9.", ARRIVED)?.day).toBe("2027-01-09");
  });

  it("reads no date without a due word, one before arrival, or one that isn't real", () => {
    expect(dueFrom("Webinar on October 14, 2026.", ARRIVED)).toBeNull();
    expect(dueFrom("Proposals were due March 3, 2026.", ARRIVED)).toBeNull();
    expect(dueFrom("Due February 30, 2027.", ARRIVED)).toBeNull();
    expect(dueFrom("Deadline is tight.", ARRIVED)).toBeNull();
  });

  it("reads both from one notice", () => {
    expect(intakePrefill("RFP 26-26 Collections. Closing 14 October 2026, 2:00 PM CST.", ARRIVED)).toEqual({ solicitation_number: "26-26", due: "2026-10-14", due_said: "Closing 14 October 2026" });
  });
});
