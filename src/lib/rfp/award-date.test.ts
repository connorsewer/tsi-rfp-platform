import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { confirmField, markNotStated, undoNotStated } from "@/lib/extract/confirm";
import { openActs } from "@/lib/today/acts";
import { awardValue, awardWords } from "./award-date";
import { teamViewer } from "@/lib/today/viewer";

describe("the award date is a day or a month (D-382)", () => {
  it("reads the ways a buyer or a person writes one", () => {
    expect(awardValue("December 2026")).toBe("2026-12");
    expect(awardValue("Dec. 2026")).toBe("2026-12");
    expect(awardValue("December, 2026")).toBe("2026-12");
    expect(awardValue("12/2026")).toBe("2026-12");
    expect(awardValue("2026-12")).toBe("2026-12");
    expect(awardValue("December 15, 2026")).toBe("2026-12-15");
    expect(awardValue("15th December 2026")).toBe("2026-12-15");
    expect(awardValue("12/15/2026")).toBe("2026-12-15");
    expect(awardValue("2026-12-15")).toBe("2026-12-15");
    expect(awardValue("2026-12-15T17:00:00")).toBe("2026-12-15");
    // A stored instant reads as its day on the RFP's clock: 03:00Z is still the 14th in New York.
    expect(awardValue("2026-12-15T03:00:00.000Z", "America/New_York")).toBe("2026-12-14");
  });

  it("refuses what names no real day or month", () => {
    for (const bad of ["Spring 2027", "N/A", "TBD", "February 30, 2026", "2026-13", "Ma 2026", ""]) expect(awardValue(bad), bad).toBeNull();
  });

  it("says a month as a month and a day as a day, with no time", () => {
    expect(awardWords("2026-12")).toBe("December 2026");
    expect(awardWords("2026-12-15")).toBe("Dec 15, 2026");
    expect(awardWords("2026-12-15T17:00:00.000Z", "America/New_York")).toBe("Dec 15, 2026");
  });
});

function seed() {
  const db = openDb(":memory:");
  const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "Oakland collections", issuer_name: "City of Oakland", lifecycle_state: "drafting", submission_timezone: "America/Los_Angeles" }).returning().get();
  const field = (field_name: string, status: "found" | "missing" | "ambiguous" = "missing", extracted_value: string | null = null) =>
    db.insert(S.extracted_fields).values({ rfp_id: rfp.rfp_id, field_name, extracted_value, normalized_value: null, confidence: status === "found" ? 0.9 : 0, status }).returning().get();
  const rfpNow = () => db.select().from(S.rfp_opportunities).all()[0];
  return { db, rfp, field, rfpNow };
}

describe("confirming the award date and fields the RFP does not state (D-382)", () => {
  it("confirms a month only, stored as the month, and refuses a word that is not a date", () => {
    const { db, field, rfpNow } = seed();
    const f = field("award_expected_datetime", "found", "December 2026");
    expect(confirmField(db, { extracted_field_id: f.extracted_field_id, human_value: "TBD", confirmed_by: "nikki.parker" })).toMatchObject({ ok: false, error: expect.stringMatching(/month and year/) });
    expect(confirmField(db, { extracted_field_id: f.extracted_field_id, human_value: "December 2026", confirmed_by: "nikki.parker" })).toMatchObject({ ok: true, applied_column: "award_expected_datetime" });
    expect(rfpNow().award_expected_datetime).toBe("2026-12");
  });

  it("settles a field the RFP does not state under the person's name, and Today stops asking", () => {
    const { db, rfp, field } = seed();
    const pre = field("pre_bid_datetime");
    const award = field("award_expected_datetime");
    const open = () => openActs(db, teamViewer(), new Date()).find((a) => a.rfpId === rfp.rfp_id && a.kind === "confirm_fields");
    expect(open()?.title).toBe("Fill 2 missing fields");
    expect(markNotStated(db, { extracted_field_id: pre.extracted_field_id, confirmed_by: "nikki.parker" })).toMatchObject({ ok: true });
    expect(markNotStated(db, { extracted_field_id: award.extracted_field_id, confirmed_by: "nikki.parker" })).toMatchObject({ ok: true });
    expect(open()).toBeUndefined();
    const row = db.select().from(S.extracted_fields).all().find((r) => r.extracted_field_id === pre.extracted_field_id);
    expect(row).toMatchObject({ status: "not_applicable", confirmed_by: "nikki.parker" });
    const event = db.select().from(S.workflow_events).all().find((e) => e.related_object_id === pre.extracted_field_id);
    expect(event).toMatchObject({ event_type: "extraction.field_confirmed", new_state: "not_applicable", actor_id: "nikki.parker" });
  });

  it("takes back Not stated: the field returns to what the read left, Today asks again, and both events stay", () => {
    const { db, rfp, field } = seed();
    const pre = field("pre_bid_datetime", "ambiguous", "TBD");
    const open = () => openActs(db, teamViewer(), new Date()).find((a) => a.rfpId === rfp.rfp_id && a.kind === "confirm_fields");
    expect(undoNotStated(db, { extracted_field_id: pre.extracted_field_id, confirmed_by: "nikki.parker" })).toMatchObject({ ok: false });
    markNotStated(db, { extracted_field_id: pre.extracted_field_id, confirmed_by: "nikki.parker" });
    expect(open()).toBeUndefined();
    expect(undoNotStated(db, { extracted_field_id: pre.extracted_field_id, confirmed_by: "nikki.parker" })).toMatchObject({ ok: true });
    const row = db.select().from(S.extracted_fields).all().find((r) => r.extracted_field_id === pre.extracted_field_id);
    expect(row).toMatchObject({ status: "ambiguous", confirmed_by: null, confirmed_at: null });
    expect(open()).toBeDefined();
    const states = db.select().from(S.workflow_events).all().filter((e) => e.related_object_id === pre.extracted_field_id).map((e) => e.new_state);
    expect(states).toEqual(["not_applicable", "ambiguous"]);
  });

  it("refuses a field a person already confirmed, so the RFP never holds two answers", () => {
    const { db, field } = seed();
    const f = field("award_expected_datetime", "found", "December 2026");
    confirmField(db, { extracted_field_id: f.extracted_field_id, human_value: "December 2026", confirmed_by: "nikki.parker" });
    expect(markNotStated(db, { extracted_field_id: f.extracted_field_id, confirmed_by: "nikki.parker" })).toMatchObject({ ok: false, error: expect.stringMatching(/Change the value/) });
  });

  it("keeps an award stored as an instant on its day when the RFP's time zone is confirmed", () => {
    const { db, rfp, field, rfpNow } = seed();
    db.update(S.rfp_opportunities).set({ submission_timezone: null, award_expected_datetime: "2026-12-15T05:00:00.000Z" }).run();
    const zone = field("submission_timezone", "found", "America/Los_Angeles");
    expect(confirmField(db, { extracted_field_id: zone.extracted_field_id, human_value: "America/Los_Angeles", confirmed_by: "nikki.parker" }).ok).toBe(true);
    // Midnight Eastern on the 15th: still the 15th, not the 14th it would read as in Pacific.
    expect(rfpNow().award_expected_datetime).toBe("2026-12-15");
    expect(rfp.rfp_id).toBeTruthy();
  });

  it("never settles a date the plan is built on this way", () => {
    const { db, field } = seed();
    const due = field("submission_deadline");
    expect(markNotStated(db, { extracted_field_id: due.extracted_field_id, confirmed_by: "nikki.parker" })).toMatchObject({ ok: false });
    expect(db.select().from(S.extracted_fields).all()[0].status).toBe("missing");
  });
});
