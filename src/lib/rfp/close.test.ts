import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { closeRfp, crmRecordGone, duplicateCandidates, handClose, keptCrmLinkToCheck, reopenRfp } from "./close";

const NIKKI = "nikki.parker";

function seed() {
  const db = openDb(":memory:");
  const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "Harbor County", issuer_name: "Harbor County", lifecycle_state: "drafting", next_action: "Draft answers" }).returning().get();
  const state = () => db.select().from(S.rfp_opportunities).all()[0];
  return { db, rfp, state };
}

describe("closing an RFP by hand", () => {
  it("withdraws with no line needed (D-545), and reopens where it left off", () => {
    const { db, rfp, state } = seed();
    expect(closeRfp(db, { rfp_id: rfp.rfp_id, reason: "withdrawn", note: "", actor_id: NIKKI }).ok).toBe(true);
    expect(state()).toMatchObject({ lifecycle_state: "withdrawn_closed", next_action: null });
    expect(handClose(db, rfp.rfp_id)).toMatchObject({ from: "drafting", reason: "withdrawn" });
    expect(closeRfp(db, { rfp_id: rfp.rfp_id, reason: "cancelled", note: "x", actor_id: NIKKI }).ok).toBe(false);
    expect(reopenRfp(db, { rfp_id: rfp.rfp_id, actor_id: NIKKI }).ok).toBe(true);
    expect(state().lifecycle_state).toBe("drafting");
    expect(reopenRfp(db, { rfp_id: rfp.rfp_id, actor_id: NIKKI }).ok).toBe(false);
  });

  it("closes a duplicate as cancelled with no note needed", () => {
    const { db, rfp, state } = seed();
    expect(closeRfp(db, { rfp_id: rfp.rfp_id, reason: "duplicate", note: "", actor_id: NIKKI }).ok).toBe(true);
    expect(state().lifecycle_state).toBe("cancelled_closed");
    const ev = db.select().from(S.workflow_events).all().at(-1)!;
    expect(ev).toMatchObject({ event_type: "rfp.state_changed", previous_state: "drafting", new_state: "cancelled_closed", metadata: { by_hand: true, close_reason: "duplicate" } });
  });

  it("offers the same buyer's RFPs to keep, and moves the copy's CRM link to the one kept (D-144)", () => {
    const db = openDb(":memory:");
    const worked = db.insert(S.rfp_opportunities).values({ rfp_name: "Saskatchewan Government Insurance RFP 26-26 Collections Services", issuer_name: "Saskatchewan Government Insurance", solicitation_number: "RFP 26-26", lifecycle_state: "awaiting_outcome" }).returning().get();
    const copy = db.insert(S.rfp_opportunities).values({ rfp_name: "Saskatchewan Government Insurance - Collections Services", issuer_name: "Saskatchewan Government Insurance", lifecycle_state: "awaiting_outcome", zoho_rfp_record_id: "900201", zoho_deal_id: "d9" }).returning().get();
    db.insert(S.rfp_opportunities).values({ rfp_name: "MassBay Collections", issuer_name: "MassBay Community College", solicitation_number: "RFP 26-26-B" }).run();
    db.insert(S.zoho_rfp_records).values({ zoho_record_id: "900201", rfp_id: copy.rfp_id }).run();

    expect(duplicateCandidates(db, copy.rfp_id).map((c) => c.name)).toEqual([worked.rfp_name]);
    expect(closeRfp(db, { rfp_id: copy.rfp_id, reason: "duplicate", note: "", actor_id: NIKKI, keep_rfp_id: copy.rfp_id }).ok).toBe(false);
    const r = closeRfp(db, { rfp_id: copy.rfp_id, reason: "duplicate", note: "", actor_id: NIKKI, keep_rfp_id: worked.rfp_id });
    expect(r).toMatchObject({ ok: true, message: expect.stringMatching(/CRM record now follows/) });

    const byId = (id: string) => db.select().from(S.rfp_opportunities).all().find((x) => x.rfp_id === id)!;
    expect(byId(worked.rfp_id)).toMatchObject({ zoho_rfp_record_id: "900201", zoho_deal_id: "d9", lifecycle_state: "awaiting_outcome" });
    expect(byId(copy.rfp_id)).toMatchObject({ zoho_rfp_record_id: null, lifecycle_state: "cancelled_closed" });
    expect(db.select().from(S.zoho_rfp_records).get()).toMatchObject({ rfp_id: worked.rfp_id });
    expect(db.select().from(S.workflow_events).all().at(-1)).toMatchObject({ metadata: expect.objectContaining({ duplicate_of: worked.rfp_id, crm_moved: true }) });
    // A closed copy is never offered to keep.
    expect(duplicateCandidates(db, worked.rfp_id)).toEqual([]);
  });

  it("moves the copy's CRM link over a kept RFP's link the CRM deleted, and only then (D-348)", async () => {
    const db = openDb(":memory:");
    // Oregon/Corvallis: the worked RFP's record was deleted in the CRM; the copy holds the record that survives.
    const worked = db.insert(S.rfp_opportunities).values({ rfp_name: "State of Oregon - Best Value Analysis", issuer_name: "State of Oregon", lifecycle_state: "drafting", zoho_rfp_record_id: "dead1", zoho_deal_id: "deal-dead" }).returning().get();
    const copy = db.insert(S.rfp_opportunities).values({ rfp_name: "City of Corvallis - Debt Collection Services (BVA)", issuer_name: "City of Corvallis", lifecycle_state: "decision_pending", zoho_rfp_record_id: "live1", zoho_deal_id: "deal-live" }).returning().get();
    db.insert(S.zoho_rfp_records).values([{ zoho_record_id: "dead1", rfp_id: worked.rfp_id }, { zoho_record_id: "live1", rfp_id: copy.rfp_id }]).run();
    const input = { rfp_id: copy.rfp_id, reason: "duplicate", note: "", actor_id: NIKKI, keep_rfp_id: worked.rfp_id };
    expect(keptCrmLinkToCheck(db, input)).toBe("dead1");
    expect(keptCrmLinkToCheck(db, { ...input, reason: "withdrawn" })).toBeNull();

    const adapter = (gone: boolean | "fail") => ({
      configured: () => true,
      rfpRecordGone: async () => {
        if (gone === "fail") throw new Error("Could not reach the CRM.");
        return gone;
      },
    });
    expect(await crmRecordGone(adapter(true), "dead1")).toBe(true);
    expect(await crmRecordGone(adapter(false), "dead1")).toBe(false);
    // A CRM it can't ask, or one not set up, never moves a link.
    expect(await crmRecordGone(adapter("fail"), "dead1")).toBe(false);
    expect(await crmRecordGone({ ...adapter(true), configured: () => false }, "dead1")).toBe(false);

    // Told about another record (the kept RFP was relinked while the CRM answered), nothing moves.
    expect(closeRfp(db, { ...input, keep_crm_gone: "other" }).message).not.toMatch(/CRM record/);
    expect(reopenRfp(db, { rfp_id: copy.rfp_id, actor_id: NIKKI }).ok).toBe(true);
    const r = closeRfp(db, { ...input, keep_crm_gone: "dead1" });
    expect(r).toMatchObject({ ok: true, message: expect.stringMatching(/CRM record now follows State of Oregon.*The old CRM record was deleted in the CRM, so it was replaced\./) });
    const byId = (id: string) => db.select().from(S.rfp_opportunities).all().find((x) => x.rfp_id === id)!;
    expect(byId(worked.rfp_id)).toMatchObject({ zoho_rfp_record_id: "live1", zoho_deal_id: "deal-live", lifecycle_state: "drafting" });
    expect(byId(copy.rfp_id)).toMatchObject({ zoho_rfp_record_id: null, lifecycle_state: "cancelled_closed" });
    // The dead record's stored copy is gone: the kept RFP holds the one live record.
    expect(db.select().from(S.zoho_rfp_records).all()).toEqual([expect.objectContaining({ zoho_record_id: "live1", rfp_id: worked.rfp_id })]);
    expect(db.select().from(S.workflow_events).all().filter((e) => e.event_type === "rfp.state_changed").at(-1)).toMatchObject({ metadata: expect.objectContaining({ crm_moved: true, crm_replaced: "dead1" }) });
  });

  it("leaves both links alone when the kept RFP's CRM record still exists (D-348)", () => {
    const db = openDb(":memory:");
    const worked = db.insert(S.rfp_opportunities).values({ rfp_name: "State of Oregon - Best Value Analysis", issuer_name: "State of Oregon", lifecycle_state: "drafting", zoho_rfp_record_id: "a1" }).returning().get();
    const copy = db.insert(S.rfp_opportunities).values({ rfp_name: "State of Oregon - BVA", issuer_name: "State of Oregon", lifecycle_state: "drafting", zoho_rfp_record_id: "b1" }).returning().get();
    const r = closeRfp(db, { rfp_id: copy.rfp_id, reason: "duplicate", note: "", actor_id: NIKKI, keep_rfp_id: worked.rfp_id });
    expect(r).toMatchObject({ ok: true, message: expect.not.stringMatching(/CRM record/) });
    const byId = (id: string) => db.select().from(S.rfp_opportunities).all().find((x) => x.rfp_id === id)!;
    expect(byId(worked.rfp_id).zoho_rfp_record_id).toBe("a1");
    expect(byId(copy.rfp_id).zoho_rfp_record_id).toBe("b1");
  });

  it("reopens an RFP closed with no change on record at awaiting its outcome, and says so (D-545)", () => {
    const { db, rfp } = seed();
    db.update(S.rfp_opportunities).set({ lifecycle_state: "lost_closed" }).run();
    expect(handClose(db, rfp.rfp_id)).toBeNull();
    expect(reopenRfp(db, { rfp_id: rfp.rfp_id, actor_id: NIKKI })).toMatchObject({ ok: true, message: expect.stringMatching(/^Signet has no record of where this was/) });
    expect(db.select().from(S.rfp_opportunities).get()?.lifecycle_state).toBe("awaiting_outcome");
  });
});
