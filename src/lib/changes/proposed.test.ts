import { desc, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { editResponse } from "@/lib/review/states";
import { addedBlockedClaims, decideProposed, GUESS_MOVED_ON, OWNER_DECIDES, pendingTargets, propose, redoFrom, SEEN_UNKNOWN, type Proposal } from "./proposed";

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
    // D-447: the id is a person's, so the record says user; Activity still reads an unpressed proposal as Signet's.
    expect(events[0]).toMatchObject({ event_type: "proposed_change.proposed", actor_type: "user", new_state: "pending", metadata: { source: "notes", count: 1 } });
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
    expect(r).toMatchObject({ ok: false, code: "moved_on", message: redoFrom(2) });
    expect(latest()).toMatchObject({ version: 2, response_text: "We use RBAC everywhere." });
    expect(changeIn(change.batch_id).decision).toBe("pending");
    // D-422: reading the newer words does not help. The rewrite was drawn from version 1, so it is redone, never laid on top.
    expect(decideProposed(db, { change_id: change.proposed_change_id, decision: "accepted", actor_id: "nikki.parker", seen_version: 2 })).toMatchObject({ ok: false, code: "moved_on" });
    expect(decideProposed(db, { change_id: change.proposed_change_id, decision: "accepted", actor_id: "nikki.parker", seen_version: 2, edited_text: "My own words." })).toMatchObject({ ok: false, code: "moved_on" });
    expect(latest().version).toBe(2);
  });

  it("refuses a version past the latest, since nobody read it, and writes nothing", () => {
    const { db, rfp_id, proposal, latest, changeIn } = seed();
    const change = changeIn(propose(db, { rfp_id, source: "notes", actor_id: "nikki.parker", proposals: [proposal()] }));
    expect(decideProposed(db, { change_id: change.proposed_change_id, decision: "accepted", actor_id: "nikki.parker", seen_version: 2 })).toEqual({ ok: false, message: SEEN_UNKNOWN("answer"), code: "invalid_input" });
    expect(latest().version).toBe(1);
    expect(changeIn(change.batch_id).decision).toBe("pending");
    expect(db.select().from(S.workflow_events).where(eq(S.workflow_events.event_type, "proposed_change.accepted")).all()).toHaveLength(0);
    expect(decideProposed(db, { change_id: change.proposed_change_id, decision: "accepted", actor_id: "nikki.parker", seen_version: 1 })).toMatchObject({ ok: true, version: 2 });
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

  it("holds the owner rule: a writer's change to an owned entry is the owner's or a super admin's to decide, and writes nothing for anyone else", () => {
    const { db } = seed();
    const owner = db.insert(S.people).values({ name: "Joel Petersen" }).returning().get();
    const entry = db.insert(S.content_items).values({ content_type: "atomic_answer", title: "Recovery rates", content_text_or_reference: "We recover 31%.", origin: "responsive_export", content_hash: "r", owner_id: owner.person_id }).returning().get();
    const unowned = db.insert(S.content_items).values({ content_type: "atomic_answer", title: "History", content_text_or_reference: "Founded in 1970.", origin: "responsive_export", content_hash: "h" }).returning().get();
    const sent = (target_id: string, base_text: string, source: "writer" | "word" = "writer") =>
      db.select().from(S.proposed_changes).where(eq(S.proposed_changes.batch_id, propose(db, { rfp_id: null, source, actor_id: "neil.ortiz", proposals: [{ target_type: "content_item", target_id, base_version: 1, base_text, current_version: 1, proposed_text: `${base_text} Updated.` }] }))).get()!;
    const version = (id: string) => db.select({ v: S.content_items.version }).from(S.content_items).where(eq(S.content_items.content_item_id, id)).get()!.v;

    const owned = sent(entry.content_item_id, "We recover 31%.");
    expect(decideProposed(db, { change_id: owned.proposed_change_id, decision: "accepted", actor_id: "neil.ortiz", who: { ids: ["neil.ortiz"], role: "writer" } })).toEqual({ ok: false, code: "not_allowed", message: OWNER_DECIDES });
    expect(decideProposed(db, { change_id: owned.proposed_change_id, decision: "rejected", actor_id: "neil.ortiz", who: { ids: ["neil.ortiz"], role: "writer" } })).toMatchObject({ ok: false, code: "not_allowed" });
    expect(db.select().from(S.proposed_changes).where(eq(S.proposed_changes.proposed_change_id, owned.proposed_change_id)).get()!.decision).toBe("pending");
    expect(version(entry.content_item_id)).toBe(1);
    expect(decideProposed(db, { change_id: owned.proposed_change_id, decision: "accepted", actor_id: owner.person_id, who: { ids: [owner.person_id], role: "writer" } })).toMatchObject({ ok: true, version: 2 });

    // A super admin decides anyone's; an entry with no owner is anyone's; a Word copy's change is not the owner rule's.
    const again = sent(entry.content_item_id, "We recover 31%. Updated.");
    expect(decideProposed(db, { change_id: again.proposed_change_id, decision: "rejected", actor_id: "connor", who: { ids: ["connor"], role: "super_admin" } })).toMatchObject({ ok: true });
    expect(decideProposed(db, { change_id: sent(unowned.content_item_id, "Founded in 1970.").proposed_change_id, decision: "accepted", actor_id: "neil.ortiz", who: { ids: ["neil.ortiz"], role: "writer" } })).toMatchObject({ ok: true, version: 2 });
    expect(decideProposed(db, { change_id: sent(entry.content_item_id, "We recover 31%. Updated.", "word").proposed_change_id, decision: "rejected", actor_id: "neil.ortiz", who: { ids: ["neil.ortiz"], role: "writer" } })).toMatchObject({ ok: true });
  });

  it("never keeps a blocked claim (D-086): accepting refuses with the claim named, an edit without it saves, and a claim the answer already held passes", () => {
    const { db, rfp_id, proposal, latest, changeIn } = seed();
    const adds = changeIn(propose(db, { rfp_id, source: "notes", actor_id: "nikki.parker", proposals: [proposal({ proposed_text: "We use RBAC and are HITRUST certified." })] }));
    const r = decideProposed(db, { change_id: adds.proposed_change_id, decision: "accepted", actor_id: "nikki.parker", seen_version: 1 });
    expect(r).toMatchObject({ ok: false, code: "blocked_claim" });
    expect((r as { message: string }).message).toContain("“HITRUST certified”");
    expect(db.select().from(S.proposed_changes).where(eq(S.proposed_changes.proposed_change_id, adds.proposed_change_id)).get()!.decision).toBe("pending");
    expect(latest().version).toBe(1);
    // The person edits the claim out, then accepts.
    expect(decideProposed(db, { change_id: adds.proposed_change_id, decision: "accepted", actor_id: "nikki.parker", seen_version: 1, edited_text: "We use RBAC and are HITRUST aligned." })).toMatchObject({ ok: true, version: 2 });
    // A claim already in the words the change read against is the approve gate's, not the change's.
    const held = changeIn(propose(db, { rfp_id, source: "notes", actor_id: "nikki.parker", proposals: [proposal({ base_version: 2, current_version: 2, base_text: "We are ISO 27001 certified.", proposed_text: "We are ISO 27001 certified, audited yearly." })] }));
    expect(decideProposed(db, { change_id: held.proposed_change_id, decision: "accepted", actor_id: "nikki.parker" })).toMatchObject({ ok: true, version: 3 });
    // Rejecting never asks.
    const more = changeIn(propose(db, { rfp_id, source: "notes", actor_id: "nikki.parker", proposals: [proposal({ base_version: 3, current_version: 3, proposed_text: "HITRUST CSF certified." })] }));
    expect(decideProposed(db, { change_id: more.proposed_change_id, decision: "rejected", actor_id: "nikki.parker" })).toMatchObject({ ok: true });
  });

  it("names each added blocked claim once, as written", () => {
    expect(addedBlockedClaims("We use RBAC.", "We are HITRUST certified. We are HITRUST certified and ISO 27001 certified.")).toEqual(["HITRUST certified", "ISO 27001 certified"]);
    expect(addedBlockedClaims("We are HITRUST certified.", "We are HITRUST certified and more.")).toEqual([]);
    expect(addedBlockedClaims("", "ISO 27001 aligned")).toEqual([]);
  });
});

describe("a best guess (D-423)", () => {
  const guess = "We use RBAC.\n\n# Audit logs\n\nLog retention: [To confirm: How long are logs kept?]";

  it("stays out of every Accept all, so only a person's own Keep takes it", () => {
    const { db, rfp_id, requirement_id, proposal } = seed();
    propose(db, { rfp_id, source: "best_guess", actor_id: "nikki.parker", proposals: [proposal({ proposed_text: guess })] });
    expect(pendingTargets(db, [requirement_id]).size).toBe(0);
    propose(db, { rfp_id, source: "notes", actor_id: "nikki.parker", proposals: [proposal()] });
    expect(pendingTargets(db, [requirement_id]).size).toBe(1);
  });

  it("is kept only on the version it was written on, and writes nothing when the answer moved on", () => {
    const { db, rfp_id, proposal, latest, changeIn, v1 } = seed();
    const change = changeIn(propose(db, { rfp_id, source: "best_guess", actor_id: "nikki.parker", proposals: [proposal({ proposed_text: guess })] }));
    editResponse(db, { response_item_id: v1.response_item_id, response_text: "We use RBAC everywhere.", actor_id: "neil.ortiz" });
    // Even read against the newer version: the guess was written for words that are gone.
    expect(decideProposed(db, { change_id: change.proposed_change_id, decision: "accepted", actor_id: "nikki.parker", seen_version: 2 })).toEqual({ ok: false, message: GUESS_MOVED_ON, code: "moved_on" });
    expect(latest().version).toBe(2);
    expect(changeIn(change.batch_id).decision).toBe("pending");
  });

  it("keeps on the version it was written on, carrying its run so the library holds it for a person", () => {
    const { db, rfp_id, proposal, latest, changeIn } = seed();
    const change = changeIn(propose(db, { rfp_id, source: "best_guess", actor_id: "nikki.parker", proposals: [proposal({ proposed_text: guess, ai_run_id: "run-047" })] }));
    expect(decideProposed(db, { change_id: change.proposed_change_id, decision: "accepted", actor_id: "nikki.parker", seen_version: 1 })).toMatchObject({ ok: true, version: 2 });
    expect(latest()).toMatchObject({ response_text: guess, ai_run_id: "run-047" });
    // A person's edit keeps the run, so the kept guess stays held from the library.
    editResponse(db, { response_item_id: latest().response_item_id, response_text: guess.replace("[To confirm: How long are logs kept?]", "seven years"), actor_id: "neil.ortiz" });
    expect(latest()).toMatchObject({ version: 3, ai_run_id: "run-047" });
  });
});
