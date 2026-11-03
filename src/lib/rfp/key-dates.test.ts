import { eq } from "drizzle-orm";
import { describe, expect, it, vi, beforeAll, afterAll } from "vitest";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { confirmField } from "@/lib/extract/confirm";
import { updateRfpDetails } from "./details";
import { keyDates } from "./key-dates";
import { deadlineConfirmation } from "./deadline-confirmed";
import { rfpBrief } from "./brief";
import { decisionInputs } from "@/lib/decide/context";

// D-359: a moment shows its year only when it is not this year, so these words are read on a fixed clock.
beforeAll(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-02T12:00:00Z"));
});
afterAll(() => vi.useRealTimers());

const NIKKI = "nikki.parker";
const DUE = "2026-11-03T22:00:00.000Z";

function seed() {
  const db = openDb(":memory:");
  const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "RIHCA", issuer_name: "RIHCA", entity: "TSI", submission_deadline: DUE, submission_timezone: "America/New_York" }).returning().get();
  const field = (field_name: string, value: string) =>
    db.insert(S.extracted_fields).values({ rfp_id: rfp.rfp_id, field_name, extracted_value: value, normalized_value: value, confidence: 0.9, status: "found" }).returning().get();
  const reload = () => db.select().from(S.rfp_opportunities).where(eq(S.rfp_opportunities.rfp_id, rfp.rfp_id)).get()!;
  return { db, rfp, field, reload };
}

describe("key dates (D-259)", () => {
  it("shows a date the read found as a suggestion until a person confirms it", () => {
    const { db, field, reload } = seed();
    const pre = field("pre_bid_datetime", "2026-10-22 10:00");
    const before = keyDates(db, reload()).find((d) => d.field === "pre_bid_datetime")!;
    expect(before).toMatchObject({ at: null, found: "2026-10-22 10:00", foundAt: "2026-10-22T14:00:00.000Z" });
    confirmField(db, { extracted_field_id: pre.extracted_field_id, human_value: "2026-10-22 10:00", confirmed_by: NIKKI });
    expect(keyDates(db, reload()).find((d) => d.field === "pre_bid_datetime")).toMatchObject({ at: "2026-10-22T14:00:00.000Z", found: null });
  });

  it("names the person behind the deadline only while the deadline is the one they set", () => {
    const { db, rfp, field, reload } = seed();
    // From the read or the CRM: nobody stands behind it.
    expect(deadlineConfirmation(db, reload())).toBeNull();
    const due = field("submission_deadline", "2026-11-03 17:00");
    confirmField(db, { extracted_field_id: due.extracted_field_id, human_value: "2026-11-03 17:00", confirmed_by: NIKKI });
    expect(deadlineConfirmation(db, reload())).toMatchObject({ by: NIKKI });
    // A later write nobody made (a CRM import) leaves the new value unconfirmed.
    db.update(S.rfp_opportunities).set({ submission_deadline: "2026-11-04T22:00:00.000Z" }).where(eq(S.rfp_opportunities.rfp_id, rfp.rfp_id)).run();
    expect(deadlineConfirmation(db, reload())).toBeNull();
    // Typed in the RFP's details, it is that person's again.
    const r = updateRfpDetails(db, { ...detailsOf(reload()), submission_deadline: "2026-11-05T17:00", actor_id: "joanna.neal" });
    expect(r.ok).toBe(true);
    expect(deadlineConfirmation(db, reload())).toMatchObject({ by: "joanna.neal" });
  });
  it("reads a date confirmed as an exact instant on the RFP's clock in the brief and the model's context", () => {
    const { db, rfp, field } = seed();
    const pre = field("pre_bid_datetime", "2026-10-01 14:00");
    // The pickers send the instant a picked time means (D-259): 2 PM Eastern.
    confirmField(db, { extracted_field_id: pre.extracted_field_id, human_value: "2026-10-01T18:00:00.000Z", confirmed_by: NIKKI });
    const shown = rfpBrief(db, rfp.rfp_id, []).fields.find((f) => f.label === "Pre-bid meeting")!.value;
    expect(shown).toBe("Oct 1, 2:00 PM Eastern time");
    expect(decisionInputs(db, rfp.rfp_id).fields.find((f) => f.field_name === "pre_bid_datetime")!.value).toBe("2026-10-01T14:00:00");
  });
});

/** The details form as it stands, so only the field a test changes moves. */
function detailsOf(rfp: typeof S.rfp_opportunities.$inferSelect) {
  return {
    rfp_id: rfp.rfp_id,
    rfp_name: rfp.rfp_name,
    issuer_name: rfp.issuer_name,
    solicitation_number: rfp.solicitation_number ?? "",
    line_of_business: rfp.line_of_business,
    entity: rfp.entity ?? "",
    submission_timezone: rfp.submission_timezone ?? "",
    questions_deadline: "",
  };
}
