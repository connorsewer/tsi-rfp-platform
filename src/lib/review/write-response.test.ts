import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import { requirements, response_items, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { approveResponse, editResponse, writeResponse } from "./states";

function seed() {
  const db: Db = openDb(":memory:");
  const rfp = db.insert(rfp_opportunities).values({ rfp_name: "SGI", issuer_name: "SGI", line_of_business: "TSI_CANADA" }).returning().get();
  const req = db.insert(requirements).values({ rfp_id: rfp.rfp_id, requirement_text: "Describe MFA.", normalized_requirement: "mfa", category: "security", source_label: "4.02" }).returning().get();
  return { db, rfp_id: rfp.rfp_id, requirement_id: req.requirement_id };
}

describe("writing an answer by hand", () => {
  it("saves version 1 under the writer's name with no run, no frozen set and no citations", () => {
    const { db, rfp_id, requirement_id } = seed();
    const r = writeResponse(db, { rfp_id, requirement_id, response_text: "  TSI enforces MFA for all user accounts.\r\n\r\nMethods: TOTP and FIDO2.  ", actor_id: "nikki.parker" });
    if (!r.ok) throw new Error(r.error);
    expect(r.response_item).toMatchObject({
      version: 1,
      status: "drafted",
      response_text: "TSI enforces MFA for all user accounts.\n\nMethods: TOTP and FIDO2.",
      ai_run_id: null,
      retrieval_snapshot_id: null,
      claims: [],
      edited_by: "nikki.parker",
    });
    expect(r.response_item.change_history).toEqual([expect.objectContaining({ action: "written", actor_id: "nikki.parker" })]);
    const [event] = db.select().from(workflow_events).where(eq(workflow_events.event_type, "response_item.written")).all();
    expect(event).toMatchObject({ actor_type: "user", actor_id: "nikki.parker", new_state: "drafted", rfp_id });
    expect(db.select().from(requirements).get()!.status).toBe("drafted");
  });

  it("then edits and approves like any other answer", () => {
    const { db, rfp_id, requirement_id } = seed();
    const first = writeResponse(db, { rfp_id, requirement_id, response_text: "First words.", actor_id: "nikki.parker" });
    if (!first.ok) throw new Error(first.error);
    const second = editResponse(db, { response_item_id: first.response_item.response_item_id, response_text: "Better words.", actor_id: "nikki.parker" });
    if (!second.ok) throw new Error(second.error);
    expect(second.response_item.version).toBe(2);
    expect(approveResponse(db, { response_item_id: second.response_item.response_item_id, actor_id: "nikki.parker" }).ok).toBe(true);
  });

  it("refuses empty text, another RFP's question, and a question that already has a version", () => {
    const { db, rfp_id, requirement_id } = seed();
    expect(writeResponse(db, { rfp_id, requirement_id, response_text: "   ", actor_id: "nikki.parker" }).ok).toBe(false);
    expect(writeResponse(db, { rfp_id: "other", requirement_id, response_text: "Words.", actor_id: "nikki.parker" }).ok).toBe(false);
    expect(writeResponse(db, { rfp_id, requirement_id, response_text: "Words.", actor_id: "" }).ok).toBe(false);
    expect(writeResponse(db, { rfp_id, requirement_id, response_text: "Words.", actor_id: "nikki.parker" }).ok).toBe(true);
    const again = writeResponse(db, { rfp_id, requirement_id, response_text: "Other words.", actor_id: "nikki.parker" });
    expect(again).toMatchObject({ ok: false });
    expect(db.select().from(response_items).all()).toHaveLength(1);
  });
});
