import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import type { RfpLifecycleState } from "@/lib/domain/enums";
import { outcome_records, rfp_opportunities } from "@/lib/domain/schema";
import { recordOutcome, resolveOutcomeMismatch } from "./submission";

// D-613 (invariants rule 16): an outcome closes an RFP only into a state it can reach. TSI passed on an RFP, so it
// is never won or lost; the outcome is still recorded (D-545).
function rfpIn(db: Db, lifecycle_state: RfpLifecycleState) {
  return db.insert(rfp_opportunities).values({ rfp_name: "Bid", issuer_name: "Issuer", lifecycle_state }).returning().get().rfp_id;
}
const stateOf = (db: Db, rfp_id: string) => db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get()!.lifecycle_state;

describe("an outcome moves an RFP only where it can go (D-613)", () => {
  it("records a won outcome on an RFP TSI passed on, and leaves it passed on", () => {
    const db = openDb(":memory:");
    const passed = rfpIn(db, "no_pursue_closed");
    expect(recordOutcome(db, { rfp_id: passed, deal_status: "Won", rfp_disposition: "won", confirmed_by: "dana" }).ok).toBe(true);
    expect(stateOf(db, passed)).toBe("no_pursue_closed");
    expect(db.select().from(outcome_records).where(eq(outcome_records.rfp_id, passed)).get()!.final_outcome).toBe("won");
  });

  it("closes a sent RFP, and a resolved mismatch corrects lost to won", () => {
    const db = openDb(":memory:");
    const sent = rfpIn(db, "awaiting_outcome");
    expect(recordOutcome(db, { rfp_id: sent, deal_status: "Lost", rfp_disposition: "lost", confirmed_by: "dana" }).ok).toBe(true);
    expect(stateOf(db, sent)).toBe("lost_closed");
    const mismatch = recordOutcome(db, { rfp_id: sent, deal_status: "Lost", rfp_disposition: "won", confirmed_by: "dana" });
    expect(mismatch.ok && mismatch.value.reconciliation_status).toBe("mismatch");
    expect(resolveOutcomeMismatch(db, { rfp_id: sent, final_outcome: "won", reason: "The award letter says won.", resolved_by: "dana" }).ok).toBe(true);
    expect(stateOf(db, sent)).toBe("won_closed");
  });

  it("a resolved mismatch on an RFP TSI passed on leaves it passed on", () => {
    const db = openDb(":memory:");
    const passed = rfpIn(db, "no_pursue_closed");
    recordOutcome(db, { rfp_id: passed, deal_status: "Won", rfp_disposition: "lost", confirmed_by: "dana" });
    expect(resolveOutcomeMismatch(db, { rfp_id: passed, final_outcome: "won", reason: "", resolved_by: "dana" }).ok).toBe(true);
    expect(stateOf(db, passed)).toBe("no_pursue_closed");
  });
});
