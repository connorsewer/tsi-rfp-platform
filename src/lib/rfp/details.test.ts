import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { readUsd, saveShortName, updateRfpDetails, VALUE_SET_IN_APP, wallInput } from "./details";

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

  it("edits the fields that used to come only from Zoho, and logs both sides", () => {
    const { db, base } = seed();
    db.insert(S.people).values({ person_id: "avery.writer", name: "Avery Writer" }).run();
    const r = updateRfpDetails(db, {
      ...base,
      account_type: "existing_client",
      estimated_annual_value: "$400,000",
      estimated_total_value: "1,200,000",
      strategic_value: "high",
      complexity: "moderate",
      service_scope: ["Early out", " bad debt ", "Early out"],
      proposal_writer_ids: ["avery.writer"],
      submission_method: ["portal", "hard_copy"],
    });
    expect(r).toMatchObject({ ok: true });
    const row = db.select().from(S.rfp_opportunities).all()[0];
    expect(row).toMatchObject({
      account_type: "existing_client",
      estimated_annual_value_usd: 400_000,
      estimated_total_value_usd: 1_200_000,
      value_source: VALUE_SET_IN_APP,
      strategic_value: "high",
      complexity_candidate: "moderate",
      service_scope: ["Early out", "bad debt"],
      proposal_writer_ids: ["avery.writer"],
      submission_method: ["portal", "hard_copy"],
    });
    const ev = db.select().from(S.workflow_events).all()[0];
    expect(ev).toMatchObject({ event_type: "rfp.details_edited", actor_id: "nikki.parker" });
    expect(ev.metadata).toMatchObject({ before: { account_type: "unknown", service_scope: [], estimated_total_value_usd: null }, after: { account_type: "existing_client", service_scope: ["Early out", "bad debt"] } });

    // The same lists again change nothing; a field left out stays as it is.
    expect(updateRfpDetails(db, { ...base, service_scope: ["Early out", "bad debt"], submission_method: ["portal", "hard_copy"] })).toMatchObject({ ok: true, changed: [] });
    expect(updateRfpDetails(db, { ...base, estimated_total_value: "" })).toMatchObject({ ok: true, changed: ["estimated_total_value_usd"] });
    expect(db.select().from(S.rfp_opportunities).all()[0]).toMatchObject({ estimated_annual_value_usd: 400_000, estimated_total_value_usd: null, value_source: VALUE_SET_IN_APP });
  });

  it("refuses a value off the schema's lists, a value that isn't dollars and a writer off the roster", () => {
    const { db, base } = seed();
    expect(updateRfpDetails(db, { ...base, account_type: "friend" }).ok).toBe(false);
    expect(updateRfpDetails(db, { ...base, strategic_value: "huge" }).ok).toBe(false);
    expect(updateRfpDetails(db, { ...base, complexity: "medium" }).ok).toBe(false);
    expect(updateRfpDetails(db, { ...base, submission_method: ["fax"] }).ok).toBe(false);
    expect(updateRfpDetails(db, { ...base, estimated_total_value: "about a million" }).ok).toBe(false);
    expect(updateRfpDetails(db, { ...base, proposal_writer_ids: ["nobody.here"] }).ok).toBe(false);
    expect(db.select().from(S.workflow_events).all()).toHaveLength(0);
    expect(readUsd("$1,250.50")).toBe(1250.5);
    expect(readUsd(" ")).toBeNull();
    expect(readUsd("-5")).toBeUndefined();
  });

  it("refuses a blank name, an unknown line and an unknown zone", () => {
    const { db, base } = seed();
    expect(updateRfpDetails(db, { ...base, rfp_name: " " }).ok).toBe(false);
    expect(updateRfpDetails(db, { ...base, line_of_business: "NOPE" }).ok).toBe(false);
    expect(updateRfpDetails(db, { ...base, submission_timezone: "Mars/Olympus" }).ok).toBe(false);
    expect(updateRfpDetails(db, { ...base, submission_deadline: "", submission_timezone: "" })).toMatchObject({ ok: true, changed: ["submission_timezone", "submission_deadline"] });
  });

  it("sets, keeps and clears the client's short name (D-219)", () => {
    const { db, base } = seed();
    expect(updateRfpDetails(db, { ...base, client_short_name: "  FAU " })).toMatchObject({ ok: true, changed: ["client_short_name"] });
    expect(db.select().from(S.rfp_opportunities).get()?.client_short_name).toBe("FAU");
    expect(updateRfpDetails(db, base)).toMatchObject({ ok: true, changed: [] });
    expect(updateRfpDetails(db, { ...base, client_short_name: "x".repeat(41) }).ok).toBe(false);
    expect(updateRfpDetails(db, { ...base, client_short_name: "" })).toMatchObject({ ok: true, changed: ["client_short_name"] });
    expect(db.select().from(S.rfp_opportunities).get()?.client_short_name).toBeNull();
  });
});

describe("saveShortName (D-415)", () => {
  it("saves only the short name, as it reads in a sentence, and records it for Undo", () => {
    const { db, rfp } = seed();
    expect(saveShortName(db, { rfp_id: rfp.rfp_id, value: "  the City ", actor_id: "neil" })).toMatchObject({ ok: true, changed: ["client_short_name"], message: "Saved the short name." });
    const row = db.select().from(S.rfp_opportunities).get()!;
    expect(row).toMatchObject({ client_short_name: "the City", rfp_name: rfp.rfp_name, entity: rfp.entity, submission_deadline: rfp.submission_deadline });
    expect(db.select().from(S.workflow_events).all()[0]).toMatchObject({ event_type: "rfp.details_edited", actor_id: "neil", metadata: { before: { client_short_name: null }, after: { client_short_name: "the City" } } });
  });

  it("changes nothing for the same name, refuses a long one and clears on blank", () => {
    const { db, rfp } = seed();
    saveShortName(db, { rfp_id: rfp.rfp_id, value: "FAU", actor_id: "neil" });
    expect(saveShortName(db, { rfp_id: rfp.rfp_id, value: "FAU", actor_id: "neil" })).toMatchObject({ ok: true, changed: [] });
    expect(saveShortName(db, { rfp_id: rfp.rfp_id, value: "x".repeat(41), actor_id: "neil" }).ok).toBe(false);
    expect(saveShortName(db, { rfp_id: rfp.rfp_id, value: "", actor_id: "neil" })).toMatchObject({ ok: true, message: "Cleared the short name." });
    expect(db.select().from(S.rfp_opportunities).get()?.client_short_name).toBeNull();
    expect(db.select().from(S.workflow_events).all()).toHaveLength(2);
  });
});
