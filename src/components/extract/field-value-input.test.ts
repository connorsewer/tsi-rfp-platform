import { describe, expect, it } from "vitest";
import { confirmedValue, pickClock, pickableOn } from "./field-value-input";

describe("one clock for picking a date (D-259)", () => {
  it("picks on the RFP's zone once it has one, else the viewer's", () => {
    expect(pickClock("America/Regina", "America/Chicago")).toEqual({ zone: "America/Regina", label: "Saskatchewan", own: true });
    expect(pickClock(null, "America/Chicago")).toEqual({ zone: "America/Chicago", label: "Central", own: false });
  });

  it("offers the read's date as the same instant on the picker's clock", () => {
    // Zone-less, no RFP zone: 9:00 on TSI's Eastern clock (D-052) is 8:00 Central.
    expect(pickableOn("q_and_a_release_datetime", "2026-10-22T09:00:00", null, "America/Chicago")).toBe("2026-10-22T08:00");
    // With the RFP's zone, the wall time is the RFP's and so is the clock.
    expect(pickableOn("q_and_a_release_datetime", "2026-10-22T09:00:00", "America/Regina", "America/Regina")).toBe("2026-10-22T09:00");
    expect(pickableOn("contract_term", "3 years", null, "America/Chicago")).toBe("3 years");
  });

  it("confirms a picked time as the instant it means on that clock, so Fields and Today agree", () => {
    expect(confirmedValue("pre_bid_datetime", "2026-10-22T08:00", "America/Chicago")).toBe("2026-10-22T13:00:00.000Z");
    expect(confirmedValue("contract_term", " 3 years ", "America/Chicago")).toBe("3 years");
  });
});
