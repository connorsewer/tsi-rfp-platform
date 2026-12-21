import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import { recordEvent } from "@/lib/domain/events";
import { rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { handWorkedRfpIds, isWorked } from "./worked";

function crmOnly() {
  const db = openDb(":memory:");
  const rfp = db.insert(rfp_opportunities).values({ rfp_name: "Valley Transit Fines", issuer_name: "Valley Transit", zoho_rfp_record_id: "900005" }).returning().get();
  const act = (event_type: string, actor_id = "dana", metadata: Record<string, unknown> = {}) =>
    recordEvent(db, { correlation_id: rfp.rfp_id, rfp_id: rfp.rfp_id, event_type: event_type as never, actor_id, related_object_type: "rfp_opportunity", related_object_id: rfp.rfp_id, metadata });
  return { db, rfp, act };
}

describe("an RFP the team works on (D-497, D-605)", () => {
  it("is worked once a person names its writer, and not by the CRM's own events", () => {
    const { db, rfp, act } = crmOnly();
    act("crm.record_linked");
    act("rfp.owner_assigned", "dana", { source: "crm" });
    act("rfp.owner_assigned", "crm.sync");
    expect(isWorked(db, rfp.rfp_id)).toBe(false);
    act("rfp.owner_assigned");
    expect(isWorked(db, rfp.rfp_id)).toBe(true);
  });

  it("is not worked by reading it or copying it out", () => {
    const { db, rfp, act } = crmOnly();
    for (const t of ["rfp.exported", "ask.conversation_shared", "export.docx_created", "proposal.downloaded"]) act(t);
    expect(isWorked(db, rfp.rfp_id)).toBe(false);
  });

  it("is not worked by an act Undo took back", () => {
    const { db, rfp, act } = crmOnly();
    const named = act("rfp.owner_assigned");
    act("rfp.owner_assigned", "dana", { reverses: named.event_id, reverses_type: "rfp.owner_assigned" });
    expect(isWorked(db, rfp.rfp_id)).toBe(false);
  });

  it("reads who acted by the rule, so a person's row stored under another word before D-447 still counts", () => {
    const { db, rfp } = crmOnly();
    // Rows from before D-447 can carry a wrong stored type; the writer no longer lets one through, so plant it.
    db.insert(workflow_events)
      .values({ correlation_id: rfp.rfp_id, rfp_id: rfp.rfp_id, event_type: "submission.receipt_recorded" as never, actor_type: "system", actor_id: "dana", event_at: new Date().toISOString() })
      .run();
    expect(isWorked(db, rfp.rfp_id)).toBe(true);
  });

  it("leaves the CRM write-back's rule as it was: a named writer alone writes nothing to the CRM", () => {
    const { db, rfp, act } = crmOnly();
    act("rfp.owner_assigned");
    expect(isWorked(db, rfp.rfp_id)).toBe(true);
    expect(handWorkedRfpIds(db, [rfp.rfp_id]).has(rfp.rfp_id)).toBe(false);
    act("rfp.details_edited");
    expect(handWorkedRfpIds(db, [rfp.rfp_id]).has(rfp.rfp_id)).toBe(true);
  });
});
