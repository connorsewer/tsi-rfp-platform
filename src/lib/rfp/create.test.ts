import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import { rfp_opportunities } from "@/lib/domain/schema";
import { createRfpRow, newRfpProblem } from "./create";

const base = { rfp_name: "Billing services", issuer_name: "County of Example", line_of_business: "HCRCM", entity: "", submission_timezone: "America/Chicago" };

describe("a new RFP's deadline (primitive obsession PR 3)", () => {
  it("stores what a person or Ask types as its moment on the deadline's clock", () => {
    const db = openDb(":memory:");
    const at = (submission_deadline: string) => {
      const r = createRfpRow(db, { ...base, submission_deadline, actor_id: "nikki.parker" });
      if (!r.ok) throw new Error(r.message);
      return db.select().from(rfp_opportunities).all().find((x) => x.rfp_id === r.rfp_id)?.submission_deadline;
    };
    expect(at("2026-12-01T17:00")).toBe("2026-12-01T23:00:00.000Z");
    // A day with no time reads as noon on that clock, as every page reads one.
    expect(at("2026-12-01")).toBe("2026-12-01T18:00:00.000Z");
  });

  it("refuses a deadline it cannot read on the card, before anything is saved", () => {
    expect(newRfpProblem({ ...base, submission_deadline: "next Tuesday" })).toBe("Enter the deadline as a date, or a date and time.");
    const db = openDb(":memory:");
    expect(createRfpRow(db, { ...base, submission_deadline: "next Tuesday", actor_id: "nikki.parker" })).toEqual({ ok: false, message: "Enter the deadline as a date, or a date and time." });
    expect(db.select().from(rfp_opportunities).all()).toHaveLength(0);
  });
});
