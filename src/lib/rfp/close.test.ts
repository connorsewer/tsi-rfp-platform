import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { closeRfp, handClose, reopenRfp } from "./close";

const NIKKI = "nikki.parker";

function seed() {
  const db = openDb(":memory:");
  const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "Harbor County", issuer_name: "Harbor County", lifecycle_state: "drafting", next_action: "Draft answers" }).returning().get();
  const state = () => db.select().from(S.rfp_opportunities).all()[0];
  return { db, rfp, state };
}

describe("closing an RFP by hand", () => {
  it("withdraws with a reason, and reopens where it left off", () => {
    const { db, rfp, state } = seed();
    expect(closeRfp(db, { rfp_id: rfp.rfp_id, reason: "withdrawn", note: "", actor_id: NIKKI }).ok).toBe(false);
    expect(closeRfp(db, { rfp_id: rfp.rfp_id, reason: "withdrawn", note: "Pricing floor too low", actor_id: NIKKI }).ok).toBe(true);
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

  it("won't reopen an RFP an outcome closed", () => {
    const { db, rfp } = seed();
    db.update(S.rfp_opportunities).set({ lifecycle_state: "lost_closed" }).run();
    expect(handClose(db, rfp.rfp_id)).toBeNull();
    expect(reopenRfp(db, { rfp_id: rfp.rfp_id, actor_id: NIKKI }).ok).toBe(false);
  });
});
