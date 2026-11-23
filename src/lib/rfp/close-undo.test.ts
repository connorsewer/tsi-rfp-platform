import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runAction, type ActionDef } from "@/lib/actions/define";
import type { Principal } from "@/lib/actions/principal";
import { REGISTRY } from "@/lib/actions/registry";
import { agentDoor } from "@/lib/agent/acts";
import { actWay } from "@/lib/ask/acts";
import { endTurn, openConversation, startTurn } from "@/lib/ask/store";
import { undoTurn } from "@/lib/ask/undo";
import { openDb, type Db } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { closedFrom, reopenRfp } from "./close";

// The CRM answers that only the record "z-dead" was deleted.
vi.mock("@/lib/crm/zoho", () => ({ crm: () => ({ configured: () => true, rfpRecordGone: async (id: string) => id === "z-dead" }) }));

// D-568: closing an RFP by hand and reopening it are acts Undo takes back, so Ask and an agent's key run them.
beforeEach(() => {
  vi.stubEnv("ASK", "on");
  vi.stubEnv("CSP", "enforce");
  vi.stubEnv("ASK_ACTS", "on");
});
afterEach(() => vi.unstubAllEnvs());

const NIKKI = { person_id: "p-nikki", actor_id: "nikki.parker", role: "writer" } as const;
const button = (correlation_id: string): Principal => ({ ...NIKKI, via: "button", correlation_id });
const close = REGISTRY.rfp_close as unknown as ActionDef;
const reopen = REGISTRY.rfp_reopen as unknown as ActionDef;

function turnOf(db: Db, rfp_id: string): Principal & { turn_id: string } {
  const base: Principal = { ...NIKKI, via: "ask", correlation_id: "ask.nikki" };
  const opened = openConversation(db, base, { scope: "rfp", rfp_id, title: "Close the copy" });
  if (!opened.ok) throw new Error(opened.message);
  const started = startTurn(db, base, { conversation_id: opened.conversation.conversation_id, message: [{ type: "text", text: "Close this one as a duplicate." }], tier: "fast" });
  if (!started.ok) throw new Error(started.message);
  endTurn(db, started.turn_id, "done");
  return { ...base, correlation_id: started.turn_id, turn_id: started.turn_id };
}

/** The live case: a copy the CRM sync added holds the CRM link, and the RFP worked in the app has none. */
function duplicatePair() {
  const db = openDb(":memory:");
  const worked = db.insert(S.rfp_opportunities).values({ rfp_name: "OHSU Self Pay and Low Dollar Insurance Services", issuer_name: "Oregon Health & Science University", lifecycle_state: "drafting", solicitation_number: null }).returning().get();
  const copy = db
    .insert(S.rfp_opportunities)
    .values({ rfp_name: "OHSU - Self Pay and Low Dollar Insurance Services", issuer_name: "Oregon Health & Science University", lifecycle_state: "planning", zoho_rfp_record_id: "z-ohsu", zoho_deal_id: "d-ohsu" })
    .returning()
    .get();
  db.insert(S.zoho_rfp_records).values({ zoho_record_id: "z-ohsu", rfp_id: copy.rfp_id, row: { "Record Id": "z-ohsu", "RFP Name": copy.rfp_name, "Client / Prospect Name": copy.issuer_name, "RFP Number (Client ID)": "RFP-2027-0019" } }).run();
  const byId = (id: string) => db.select().from(S.rfp_opportunities).where(eq(S.rfp_opportunities.rfp_id, id)).get()!;
  return { db, worked, copy, byId };
}

describe("closing and reopening an RFP by hand, with Undo (D-568)", () => {
  it("are do acts Undo reverses: Ask runs them, and a key with the work lane runs them", () => {
    for (const def of [close, reopen]) {
      expect([def.class, def.undo]).toEqual(["do", "reversed"]);
      expect(actWay(def)).toBe("runs");
      expect(agentDoor(def, new Set(["read", "work"]), "writer")).toBe("runs");
      expect(agentDoor(def, new Set(["read"]), "writer")).toBeNull();
    }
  });

  it("Undo of a duplicate close opens the copy where it was and moves the CRM link and the filled-in fields back", async () => {
    const { db, worked, copy, byId } = duplicatePair();
    const turn = turnOf(db, copy.rfp_id);
    expect(await runAction(close, turn, { rfp_id: copy.rfp_id, reason: "duplicate", note: "", keep_rfp_id: worked.rfp_id }, { db })).toMatchObject({ ok: true });
    expect(byId(worked.rfp_id)).toMatchObject({ zoho_rfp_record_id: "z-ohsu", solicitation_number: "RFP-2027-0019" });
    expect(byId(copy.rfp_id)).toMatchObject({ lifecycle_state: "cancelled_closed", zoho_rfp_record_id: null });

    expect(undoTurn(db, button("b-undo"), turn.turn_id)).toMatchObject({ ok: true });

    expect(byId(copy.rfp_id)).toMatchObject({ lifecycle_state: "planning", zoho_rfp_record_id: "z-ohsu", zoho_deal_id: "d-ohsu" });
    expect(byId(worked.rfp_id)).toMatchObject({ lifecycle_state: "drafting", zoho_rfp_record_id: null, zoho_deal_id: null, solicitation_number: null });
    expect(db.select().from(S.zoho_rfp_records).get()).toMatchObject({ zoho_record_id: "z-ohsu", rfp_id: copy.rfp_id });
    // Write-back reads the newest link of a record, so the copy's link is on the record again.
    const links = db.select().from(S.workflow_events).where(eq(S.workflow_events.event_type, "crm.record_linked")).all();
    expect(links.at(-1)).toMatchObject({ rfp_id: copy.rfp_id, metadata: expect.objectContaining({ zoho_record_id: "z-ohsu" }) });
  });

  it("Undo of a plain close puts the RFP back at its stage, and Undo of a reopen closes it again", async () => {
    const { db, worked, byId } = duplicatePair();
    const first = turnOf(db, worked.rfp_id);
    await runAction(close, first, { rfp_id: worked.rfp_id, reason: "withdrawn", note: "Out of scope." }, { db });
    expect(byId(worked.rfp_id).lifecycle_state).toBe("withdrawn_closed");
    expect(undoTurn(db, button("b-1"), first.turn_id)).toMatchObject({ ok: true });
    expect(byId(worked.rfp_id).lifecycle_state).toBe("drafting");

    await runAction(close, button("b-2"), { rfp_id: worked.rfp_id, reason: "cancelled", note: "" }, { db });
    const second = turnOf(db, worked.rfp_id);
    expect(await runAction(reopen, second, { rfp_id: worked.rfp_id }, { db })).toMatchObject({ ok: true });
    expect(byId(worked.rfp_id).lifecycle_state).toBe("drafting");
    expect(undoTurn(db, button("b-3"), second.turn_id)).toMatchObject({ ok: true });
    expect(byId(worked.rfp_id).lifecycle_state).toBe("cancelled_closed");
    // Closed again by Undo, it still reopens where it left off.
    expect(closedFrom(db, worked.rfp_id)).toMatchObject({ from: "drafting", by_hand: true });
  });

  it("leaves a close that someone moved on from since, and says why", async () => {
    const { db, worked, byId } = duplicatePair();
    const turn = turnOf(db, worked.rfp_id);
    await runAction(close, turn, { rfp_id: worked.rfp_id, reason: "withdrawn", note: "" }, { db });
    // Reopened by hand and closed again as cancelled: the turn's close is not what holds the RFP now.
    reopenRfp(db, { rfp_id: worked.rfp_id, actor_id: "joana.neal" });
    await runAction(close, button("b-9"), { rfp_id: worked.rfp_id, reason: "cancelled", note: "" }, { db });
    expect(undoTurn(db, button("b-10"), turn.turn_id)).toMatchObject({ ok: false });
    expect(byId(worked.rfp_id).lifecycle_state).toBe("cancelled_closed");
  });

  it("leaves a duplicate close that replaced a CRM record the CRM deleted (D-348), and names Reopen", async () => {
    const { db, worked, copy, byId } = duplicatePair();
    db.update(S.rfp_opportunities).set({ zoho_rfp_record_id: "z-dead" }).where(eq(S.rfp_opportunities.rfp_id, worked.rfp_id)).run();
    db.insert(S.zoho_rfp_records).values({ zoho_record_id: "z-dead", rfp_id: worked.rfp_id }).run();
    const turn = turnOf(db, copy.rfp_id);
    // The CRM says z-dead is gone, so the copy's live record replaces it.
    expect(await runAction(close, turn, { rfp_id: copy.rfp_id, reason: "duplicate", note: "", keep_rfp_id: worked.rfp_id }, { db })).toMatchObject({ ok: true, message: expect.stringMatching(/replaced/) });
    const r = undoTurn(db, button("b-2"), turn.turn_id);
    expect(r).toMatchObject({ ok: false, kept: [expect.objectContaining({ why: expect.stringMatching(/Reopen/) })] });
    expect(byId(copy.rfp_id).lifecycle_state).toBe("cancelled_closed");
  });
});
