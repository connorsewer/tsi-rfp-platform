import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { updateRfpDetails, wallInput } from "./details";

function seed() {
  const db = openDb(":memory:");
  const rfp = db
    .insert(S.rfp_opportunities)
    .values({ rfp_name: "City of Regina collections", issuer_name: "Regina", line_of_business: "ARM", entity: "TSI", submission_deadline: "2026-10-03T19:00:00.000Z", submission_timezone: "America/Chicago" })
    .returning()
    .get();
  const base = { rfp_id: rfp.rfp_id, rfp_name: rfp.rfp_name, issuer_name: "Regina", solicitation_number: "", line_of_business: "ARM", entity: "TSI", submission_deadline: wallInput(rfp.submission_deadline, rfp.submission_timezone), submission_timezone: "America/Chicago", questions_deadline: "", actor_id: "nikki.parker" };
  return { db, rfp, base };
}

describe("updateRfpDetails", () => {
  it("reads the stored deadline back as the wall time a person edits", () => {
    const { base } = seed();
    expect(base.submission_deadline).toBe("2026-10-03T14:00");
  });

  it("saves nothing when nothing changed, so opening and saving never shifts a date", () => {
    const { db, base } = seed();
    expect(updateRfpDetails(db, base)).toMatchObject({ ok: true, changed: [] });
    expect(db.select().from(S.workflow_events).all()).toHaveLength(0);
  });

  it("fixes the name, entity and due date, and logs what each was", () => {
    const { db, rfp, base } = seed();
    const r = updateRfpDetails(db, { ...base, rfp_name: "City of Regina: collections", entity: "TSI_CANADA", submission_deadline: "2026-10-10T14:00" });
    expect(r).toMatchObject({ ok: true, changed: ["rfp_name", "entity", "submission_deadline"] });
    const row = db.select().from(S.rfp_opportunities).all()[0];
    expect(row).toMatchObject({ rfp_name: "City of Regina: collections", entity: "TSI_CANADA", submission_deadline: "2026-10-10T19:00:00.000Z" });
    const ev = db.select().from(S.workflow_events).all()[0];
    expect(ev).toMatchObject({ event_type: "rfp.details_edited", rfp_id: rfp.rfp_id, metadata: { before: { rfp_name: "City of Regina collections" } } });
  });

  it("refuses a blank name, an unknown line and an unknown zone", () => {
    const { db, base } = seed();
    expect(updateRfpDetails(db, { ...base, rfp_name: " " }).ok).toBe(false);
    expect(updateRfpDetails(db, { ...base, line_of_business: "NOPE" }).ok).toBe(false);
    expect(updateRfpDetails(db, { ...base, submission_timezone: "Mars/Olympus" }).ok).toBe(false);
    expect(updateRfpDetails(db, { ...base, submission_deadline: "", submission_timezone: "" })).toMatchObject({ ok: true, changed: ["submission_timezone", "submission_deadline"] });
  });
});
