import { desc, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { editResponse } from "@/lib/review/states";
import { decideProposed, pendingTargets, propose, type Proposal } from "./proposed";

const SRC = "9281c018-9216-40bc-92c6-03d41211f61d";

function seed() {
  const db: Db = openDb(":memory:");
  const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "SGI RFP", issuer_name: "SGI", line_of_business: "TSI_CANADA" }).returning().get();
  const q = db.insert(S.requirements).values({ rfp_id: rfp.rfp_id, ordinal: 0, requirement_text: "Question 4.01", normalized_requirement: "4.01", category: "security", source_label: "4.01" }).returning().get();
  const v1 = db.insert(S.response_items).values({ rfp_id: rfp.rfp_id, requirement_id: q.requirement_id, version: 1, response_text: "We use RBAC." }).returning().get();
  const proposal = (over: Partial<Proposal> = {}): Proposal => ({
    target_type: "response_item",
    target_id: q.requirement_id,
    base_version: 1,
    base_text: "We use RBAC.",
    current_version: 1,
    proposed_text: `We use role-based access control. [${SRC}]`,
    reason: "Spell out RBAC",
    ...over,
  });
  const latest = () => db.select().from(S.response_items).where(eq(S.response_items.requirement_id, q.requirement_id)).orderBy(desc(S.response_items.version)).get()!;
  const changeIn = (batch_id: string) => db.select().from(S.proposed_changes).where(eq(S.proposed_changes.batch_id, batch_id)).get()!;
  return { db, rfp_id: rfp.rfp_id, requirement_id: q.requirement_id, v1, proposal, latest, changeIn };
}

const provenance = {
  retrieval_snapshot_id: null,
  source_content_item_ids: [SRC],
  sources: [{ source_object_type: "content_item" as const, source_object_id: SRC, locator_value: "Access control", checksum: "abc" }],
  claims: [{ claim_text: "We use role-based access control.", source_ids: [SRC], support_class: "direct_source" }],
  unsupported_inferences: [],
};

describe("propose", () => {
  it("records one proposed event per call, on the batch's correlation", () => {
    const { db, rfp_id, proposal } = seed();
    const batch_id = propose(db, { rfp_id, source: "notes", actor_id: "nikki.parker", proposals: [proposal()] });
    const events = db.select().from(S.workflow_events).where(eq(S.workflow_events.correlation_id, batch_id)).all();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ event_type: "proposed_change.proposed", actor_type: "system", new_state: "pending", metadata: { source: "notes", count: 1 } });
  });

  it("writes nothing for an empty batch", () => {
    const { db, rfp_id } = seed();
    propose(db, { rfp_id, source: "consistency", actor_id: "nikki.parker", proposals: [] });
    expect(db.select().from(S.workflow_events).all()).toHaveLength(0);
  });
});

describe("decideProposed", () => {
  it("refuses a second accept and leaves one new version", () => {
    const { db, rfp_id, proposal, latest, changeIn } = seed();
    const change = changeIn(propose(db, { rfp_id, source: "notes", actor_id: "nikki.parker", proposals: [proposal()] }));
    expect(decideProposed(db, { change_id: change.proposed_change_id, decision: "accepted", actor_id: "nikki.parker", seen_version: 1 })).toMatchObject({ ok: true, version: 2 });
    expect(decideProposed(db, { change_id: change.proposed_change_id, decision: "accepted", actor_id: "neil.ortiz", seen_version: 1 }).ok).toBe(false);
    expect(latest().version).toBe(2);
    expect(db.select().from(S.workflow_events).where(eq(S.workflow_events.event_type, "proposed_change.accepted")).all()).toHaveLength(1);
  });

  it("refuses when the answer moved past the version the person read, and writes nothing", () => {
    const { db, rfp_id, proposal, latest, changeIn, v1 } = seed();
    const change = changeIn(propose(db, { rfp_id, source: "notes", actor_id: "nikki.parker", proposals: [proposal()] }));
    editResponse(db, { response_item_id: v1.response_item_id, response_text: "We use RBAC everywhere.", actor_id: "neil.ortiz" });
    const r = decideProposed(db, { change_id: change.proposed_change_id, decision: "accepted", actor_id: "nikki.parker", seen_version: 1 });
    expect(r).toMatchObject({ ok: false, message: expect.stringContaining("changed since you opened this") });
    expect(latest()).toMatchObject({ version: 2, response_text: "We use RBAC everywhere." });
    expect(changeIn(change.batch_id).decision).toBe("pending");
    // Read again: the card now sends the newer version, and the accept lands on top.
    expect(decideProposed(db, { change_id: change.proposed_change_id, decision: "accepted", actor_id: "nikki.parker", seen_version: 2 })).toMatchObject({ ok: true, version: 3 });
  });

  it("accepts a change the answer already reads, without a new version, and frees the next pass", () => {
    const { db, rfp_id, requirement_id, proposal, latest, changeIn, v1 } = seed();
    const change = changeIn(propose(db, { rfp_id, source: "notes", actor_id: "nikki.parker", proposals: [proposal()] }));
    editResponse(db, { response_item_id: v1.response_item_id, response_text: change.proposed_text, actor_id: "neil.ortiz" });
    const r = decideProposed(db, { change_id: change.proposed_change_id, decision: "accepted", actor_id: "nikki.parker", seen_version: 2 });
    expect(r).toMatchObject({ ok: true, version: 2, message: expect.stringContaining("already reads this way") });
    expect(latest().version).toBe(2);
    expect(changeIn(change.batch_id)).toMatchObject({ decision: "accepted", result_version: 2 });
    expect(pendingTargets(db, [requirement_id]).size).toBe(0);
  });

  it("carries the proposing run, its sources and claims onto the accepted version", () => {
    const { db, rfp_id, proposal, latest, changeIn } = seed();
    const change = changeIn(propose(db, { rfp_id, source: "notes", actor_id: "nikki.parker", proposals: [proposal({ ai_run_id: "run-1", provenance })] }));
    decideProposed(db, { change_id: change.proposed_change_id, decision: "accepted", actor_id: "nikki.parker" });
    const v2 = latest();
    expect(v2).toMatchObject({ version: 2, ai_run_id: "run-1", source_content_item_ids: [SRC], claims: provenance.claims });
    expect(v2.source_reference_ids).toHaveLength(1);
    const ref = db.select().from(S.source_references).where(eq(S.source_references.source_reference_id, v2.source_reference_ids[0])).get();
    expect(ref).toMatchObject({ source_object_id: SRC, captured_by: "changes.decideProposed" });
  });

  it("keeps the sources but drops the claims when the person edits the proposal first", () => {
    const { db, rfp_id, proposal, latest, changeIn } = seed();
    const change = changeIn(propose(db, { rfp_id, source: "notes", actor_id: "nikki.parker", proposals: [proposal({ ai_run_id: "run-1", provenance })] }));
    decideProposed(db, { change_id: change.proposed_change_id, decision: "accepted", actor_id: "nikki.parker", edited_text: "We use role-based access control, reviewed quarterly. [S1]" });
    expect(latest()).toMatchObject({ version: 2, ai_run_id: "run-1", source_content_item_ids: [SRC], claims: [] });
    expect(latest().response_text).toBe(`We use role-based access control, reviewed quarterly. [${SRC}]`);
  });
});
