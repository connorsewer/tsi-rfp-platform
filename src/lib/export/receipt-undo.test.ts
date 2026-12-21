import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import { recordEvent } from "@/lib/domain/events";
import { accounts, content_items, outcome_records, people, requirements, response_items, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { ensureFts, reindexAll } from "@/lib/retrieve/fts";
import { contentHash } from "@/lib/retrieve/import";
import { decidedIds, libraryInbox } from "@/lib/library/inbox";
import { editContentItem } from "@/lib/library/edit";
import { REVERSERS } from "@/lib/actions/reversers";
import type { Principal } from "@/lib/actions/principal";
import { runAction, type ActionDef } from "@/lib/actions/define";
import { REGISTRY } from "@/lib/actions/registry";
import { endTurn, openConversation, startTurn } from "@/lib/ask/store";
import { undoTurn } from "@/lib/ask/undo";
import { recordReceipt } from "./submission";
import { insertReceipt, latestLiveReceipt, withdrawnReceipts } from "./receipts";
import { putBackReceipt, takeBackPreview, takeBackReceipt } from "./receipt-undo";
import { submissionPage } from "./submission-page";

const MFA = "TSI requires multi-factor authentication for every workforce login, including remote access, privileged accounts and all client-facing systems, using an authenticator app or hardware key.";
const DR = "TSI tests disaster recovery twice a year with a full failover to the secondary data center in Kansas City, and restores critical systems within four hours.";

beforeEach(() => vi.useFakeTimers({ now: new Date("2026-11-20T12:00:00.000Z"), toFake: ["Date"] }));
afterEach(() => vi.useRealTimers());

function seed(db: Db) {
  const admin = db.insert(people).values({ name: "Connor Admin" }).returning().get();
  db.insert(accounts).values({ person_id: admin.person_id, actor_id: "connor.admin", role: "super_admin" }).run();
  db.insert(content_items)
    .values({ title: "Do you require multi-factor authentication?", content_type: "atomic_answer", content_text_or_reference: MFA, content_hash: contentHash("mfa", MFA), origin: "responsive_export", trust_status: "approved_trusted", domain_tags: ["information_security"] })
    .run();
  ensureFts(db);
  reindexAll(db);
  const rfp = db.insert(rfp_opportunities).values({ rfp_name: "PECO collections", issuer_name: "PECO Energy", line_of_business: "ARM", lifecycle_state: "final_qa", submission_state: "authorized", blocker: "Waiting on the portal" }).returning().get();
  const req = db.insert(requirements).values({ rfp_id: rfp.rfp_id, ordinal: 0, requirement_text: "How often do you test disaster recovery?", normalized_requirement: "how often do you test disaster recovery?", category: "security", source_label: "3.1" }).returning().get();
  const answer = db
    .insert(response_items)
    .values({ rfp_id: rfp.rfp_id, requirement_id: req.requirement_id, response_text: DR, status: "approved", owner_approved_by: "connor.admin", owner_approved_at: "2026-11-19T15:00:00.000Z", created_at: "2026-11-19T09:00:00.000Z" })
    .returning()
    .get();
  const receive = () => {
    const r = recordReceipt(db, { rfp_id: rfp.rfp_id, submitted_by: "connor.admin", submission_method: "portal", confirmation_type: "portal_screen", confirmation_identifier: "PECO-1", evidence_references: [] });
    if (!r.ok) throw new Error(r.error);
    return r.value;
  };
  return { rfp, answer, receive };
}

const rfpOf = (db: Db, id: string) => db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, id)).get()!;
const added = (db: Db) => db.select().from(content_items).where(eq(content_items.origin, "rfp_answer")).get();
const inFromRfps = (db: Db, id: string) => libraryInbox(db).open.some((c) => c.id === `response_item:${id}`);

describe("taking a receipt back (D-572)", () => {
  it("withdraws it, puts the state back, archives what the carry added, and its answers leave From RFPs", () => {
    const db = openDb(":memory:");
    const s = seed(db);
    const receipt = s.receive();
    expect(rfpOf(db, s.rfp.rfp_id)).toMatchObject({ lifecycle_state: "awaiting_outcome", submission_state: "confirmed", blocker: null });
    expect(added(db)).toMatchObject({ trust_status: "approved_with_conditions" });
    expect(takeBackPreview(db, receipt.submission_receipt_id)).toMatchObject({ ok: true, leaving: 1, says: "Take back this receipt: 1 answer leaves From RFPs" });

    const r = takeBackReceipt(db, { receipt_id: receipt.submission_receipt_id, actor_id: "connor.admin" });
    expect(r).toEqual({ ok: true, message: "Receipt taken back. 1 answer left From RFPs, and the Library gave back 1 entry. The state is back to final QA." });
    expect(latestLiveReceipt(db, s.rfp.rfp_id)).toBeUndefined();
    expect(withdrawnReceipts(db, s.rfp.rfp_id)[0]).toMatchObject({ withdrawn_by: "connor.admin" });
    expect(rfpOf(db, s.rfp.rfp_id)).toMatchObject({ lifecycle_state: "final_qa", submission_state: "authorized", blocker: "Waiting on the portal" });
    expect(added(db)).toMatchObject({ trust_status: "archived" });
    expect(inFromRfps(db, s.answer.response_item_id)).toBe(false);
    // The carry's decision no longer counts, so a new receipt carries the answer again.
    expect(decidedIds(db).has(`response_item:${s.answer.response_item_id}`)).toBe(false);
    expect(takeBackReceipt(db, { receipt_id: receipt.submission_receipt_id, actor_id: "connor.admin" })).toEqual({ ok: false, message: "That receipt was already taken back." });
  });

  it("putting it back is the same record, and leaves the Library and the state as the receipt left them", () => {
    const db = openDb(":memory:");
    const s = seed(db);
    const receipt = s.receive();
    const after = { words: added(db)!.content_text_or_reference, trust: added(db)!.trust_status };
    takeBackReceipt(db, { receipt_id: receipt.submission_receipt_id, actor_id: "connor.admin" });
    expect(putBackReceipt(db, { receipt_id: receipt.submission_receipt_id, actor_id: "connor.admin" })).toEqual({ ok: true, message: "Receipt put back." });
    expect(latestLiveReceipt(db, s.rfp.rfp_id)?.submission_receipt_id).toBe(receipt.submission_receipt_id);
    expect(rfpOf(db, s.rfp.rfp_id)).toMatchObject({ lifecycle_state: "awaiting_outcome", submission_state: "confirmed", blocker: null });
    expect({ words: added(db)!.content_text_or_reference, trust: added(db)!.trust_status }).toEqual(after);
    expect(decidedIds(db).has(`response_item:${s.answer.response_item_id}`)).toBe(true);
  });

  it("keeps what another live receipt still sent, and the state that receipt left", () => {
    const db = openDb(":memory:");
    const s = seed(db);
    s.receive();
    const second = s.receive();
    const r = takeBackReceipt(db, { receipt_id: second.submission_receipt_id, actor_id: "connor.admin" });
    expect(r.message).toBe("Receipt taken back. 0 answers left From RFPs. The RFP stays sent: another receipt is on record.");
    expect(added(db)).toMatchObject({ trust_status: "approved_with_conditions" });
    expect(rfpOf(db, s.rfp.rfp_id).lifecycle_state).toBe("awaiting_outcome");
    expect(inFromRfps(db, s.answer.response_item_id)).toBe(false); // decided: the Library took it.
  });

  it("never moves an outcome, and leaves an entry edited since, by name", () => {
    const db = openDb(":memory:");
    const s = seed(db);
    const receipt = s.receive();
    const entry = added(db)!;
    editContentItem(db, { content_item_id: entry.content_item_id, body: `${DR} Results go to the client.`, actor_id: "connor.admin", via: "app", base_version: entry.version });
    db.insert(outcome_records).values({ rfp_id: s.rfp.rfp_id, deal_status: "Won", final_outcome: "won", confirmed_by: "connor.admin", confirmed_at: "2026-11-20T11:00:00.000Z" } as typeof outcome_records.$inferInsert).run();
    const r = takeBackReceipt(db, { receipt_id: receipt.submission_receipt_id, actor_id: "connor.admin" });
    expect(r.message).toBe(`Receipt taken back. 1 answer left From RFPs. The RFP stays closed because an outcome was recorded. “${entry.title}” stays: it was edited since.`);
    expect(rfpOf(db, s.rfp.rfp_id).lifecycle_state).toBe("awaiting_outcome");
  });

  it("leaves the state of a receipt older than the record of the state before it, and says so", () => {
    const db = openDb(":memory:");
    const s = seed(db);
    // A receipt recorded before its event kept the state before it.
    const receipt = insertReceipt(db, { rfp_id: s.rfp.rfp_id, submitted_at: "2026-10-01T12:00:00.000Z", submission_method: "portal", submitted_by: "connor.admin", confirmation_type: "portal_screen", shipped_response_item_ids: [s.answer.response_item_id], delivery_status: "submitted" });
    recordEvent(db, { rfp_id: s.rfp.rfp_id, event_type: "submission.receipt_recorded", actor_type: "user", actor_id: "connor.admin", correlation_id: "old", previous_state: "final_qa", new_state: "awaiting_outcome", related_object_type: "submission_receipt", related_object_id: receipt.submission_receipt_id, metadata: { through_state: "submitted" } });
    db.update(rfp_opportunities).set({ lifecycle_state: "awaiting_outcome", submission_state: "confirmed", blocker: null }).where(eq(rfp_opportunities.rfp_id, s.rfp.rfp_id)).run();
    const r = takeBackReceipt(db, { receipt_id: receipt.submission_receipt_id, actor_id: "connor.admin" });
    expect(r.message).toContain("The RFP stays awaiting outcome: this receipt is older than the record of the state before it.");
    expect(rfpOf(db, s.rfp.rfp_id).lifecycle_state).toBe("awaiting_outcome");
  });

  it("a draft on another RFP that used the carried words keeps them", () => {
    const db = openDb(":memory:");
    const s = seed(db);
    const receipt = s.receive();
    const entry = added(db)!;
    const other = db.insert(rfp_opportunities).values({ rfp_name: "OHSU collections", issuer_name: "OHSU", line_of_business: "ARM" }).returning().get();
    const q = db.insert(requirements).values({ rfp_id: other.rfp_id, ordinal: 0, requirement_text: "Disaster recovery?", normalized_requirement: "disaster recovery?", category: "security" }).returning().get();
    const draft = db.insert(response_items).values({ rfp_id: other.rfp_id, requirement_id: q.requirement_id, response_text: entry.content_text_or_reference, status: "drafted", source_content_item_ids: [entry.content_item_id] }).returning().get();
    takeBackReceipt(db, { receipt_id: receipt.submission_receipt_id, actor_id: "connor.admin" });
    expect(db.select().from(response_items).where(eq(response_items.response_item_id, draft.response_item_id)).get()!.response_text).toBe(entry.content_text_or_reference);
  });

  it("Undo this turn takes the receipt back, and undoing that puts it back", () => {
    const db = openDb(":memory:");
    const s = seed(db);
    const receipt = s.receive();
    const principal = { person_id: "p", actor_id: "connor.admin", role: "super_admin", via: "ask", correlation_id: "t" } as Principal;
    const recorded = db.select().from(workflow_events).where(eq(workflow_events.event_type, "submission.receipt_recorded")).get()!;
    expect(REVERSERS["submission.receipt_recorded"]!(db, recorded, { principal, undoes_turn: "turn-1" })).toEqual({ ok: true });
    expect(latestLiveReceipt(db, s.rfp.rfp_id)).toBeUndefined();
    const withdrawn = db.select().from(workflow_events).where(eq(workflow_events.event_type, "submission.receipt_withdrawn")).get()!;
    expect(withdrawn.metadata).toMatchObject({ reverses: recorded.event_id, undoes_turn: "turn-1" });
    expect(REVERSERS["submission.receipt_withdrawn"]!(db, withdrawn, { principal, undoes_turn: "turn-2" })).toEqual({ ok: true });
    expect(latestLiveReceipt(db, s.rfp.rfp_id)?.submission_receipt_id).toBe(receipt.submission_receipt_id);
  });

  it("the Checklist's line names when the receipt was taken back, not when it was recorded", () => {
    const db = openDb(":memory:");
    const s = seed(db);
    const receipt = s.receive();
    vi.setSystemTime(new Date("2026-11-20T15:30:00.000Z"));
    takeBackReceipt(db, { receipt_id: receipt.submission_receipt_id, actor_id: "connor.admin" });
    const page = submissionPage(db, s.rfp.rfp_id)!;
    expect(page.receipt).toBeFalsy();
    expect(page.takenBack).toMatchObject({ submission_receipt_id: receipt.submission_receipt_id, withdrawn_by: "connor.admin", withdrawn_at: "2026-11-20T15:30:00.000Z" });
    expect(page.takenBack!.submitted_at).toBe("2026-11-20T12:00:00.000Z");
  });

  it("names Zoho when a sync wrote the submitted date", () => {
    const db = openDb(":memory:");
    const s = seed(db);
    const receipt = s.receive();
    recordEvent(db, { rfp_id: s.rfp.rfp_id, event_type: "crm.fields_written", actor_type: "user", actor_id: "connor.admin", correlation_id: "crm", metadata: { zoho_record_id: "z1", fields: { Submission_Date: "2026-11-20" } } });
    expect(takeBackReceipt(db, { receipt_id: receipt.submission_receipt_id, actor_id: "connor.admin" }).message).toContain("Zoho still shows the submitted date.");
  });
});

/** A finished Ask turn on the RFP, and the principal its acts run as. */
function turnOf(db: Db, rfp_id: string): { turn_id: string; asAsk: Principal } {
  const base: Principal = { person_id: "p", actor_id: "connor.admin", role: "super_admin", via: "ask", correlation_id: "ask.connor.admin" };
  const opened = openConversation(db, base, { scope: "rfp", rfp_id, title: "Receipt" });
  if (!opened.ok) throw new Error(opened.message);
  const started = startTurn(db, base, { conversation_id: opened.conversation.conversation_id, message: [{ type: "text", text: "Record the receipt." }], tier: "fast" });
  if (!started.ok) throw new Error(started.message);
  endTurn(db, started.turn_id, "done");
  return { turn_id: started.turn_id, asAsk: { ...base, correlation_id: started.turn_id, turn_id: started.turn_id } };
}

describe("Undo this turn on the receipt acts (D-572)", () => {
  const atButton = { person_id: "p", actor_id: "connor.admin", role: "super_admin", via: "button", correlation_id: "undo-1" } as Principal;
  const events = (db: Db) => db.select().from(workflow_events).all();
  beforeEach(() => {
    vi.stubEnv("ASK", "on");
    vi.stubEnv("CSP", "enforce");
    vi.stubEnv("ASK_ACTS", "on");
  });
  afterEach(() => vi.unstubAllEnvs());

  it("Record the receipt: Undo this turn takes the receipt back, reversing each event the act wrote", async () => {
    const db = openDb(":memory:");
    const s = seed(db);
    const { turn_id, asAsk } = turnOf(db, s.rfp.rfp_id);
    const before = events(db).length;
    const r = await runAction(REGISTRY.submission_record_receipt as unknown as ActionDef, asAsk, { rfp_id: s.rfp.rfp_id, submission_method: "portal", confirmation_type: "portal_screen", confirmation_identifier: "PECO-1", evidence_references: [] }, { db });
    expect(r, JSON.stringify(r)).toMatchObject({ ok: true });
    const wrote = events(db).slice(before);
    expect(latestLiveReceipt(db, s.rfp.rfp_id)).toBeDefined();
    expect(added(db)).toMatchObject({ trust_status: "approved_with_conditions" });

    vi.stubEnv("ASK_ACTS", "");
    expect(undoTurn(db, atButton, turn_id)).toMatchObject({ ok: true, kept: [] });
    expect(latestLiveReceipt(db, s.rfp.rfp_id)).toBeUndefined();
    expect(added(db)).toMatchObject({ trust_status: "archived" });
    expect(rfpOf(db, s.rfp.rfp_id)).toMatchObject({ submission_state: "authorized", blocker: "Waiting on the portal" });
    const reversals = events(db).slice(before + wrote.length);
    // The Library's own changes are taken back inside the receipt's reverse, so only the receipt's event names what it reverses.
    expect(reversals.map((e) => e.metadata.reverses).filter(Boolean).sort()).toEqual(wrote.filter((e) => e.event_type === "submission.receipt_recorded").map((e) => e.event_id));
  });

  it("Take back the receipt: Undo this turn puts the receipt back as it was", async () => {
    const db = openDb(":memory:");
    const s = seed(db);
    const receipt = s.receive();
    const stateBefore = rfpOf(db, s.rfp.rfp_id).submission_state;
    const trustBefore = added(db)!.trust_status;
    const { turn_id, asAsk } = turnOf(db, s.rfp.rfp_id);
    const before = events(db).length;
    const r = await runAction(REGISTRY.submission_receipt_take_back as unknown as ActionDef, asAsk, { rfp_id: s.rfp.rfp_id, receipt_id: null }, { db });
    expect(r, JSON.stringify(r)).toMatchObject({ ok: true });
    const wrote = events(db).slice(before);
    expect(latestLiveReceipt(db, s.rfp.rfp_id)).toBeUndefined();

    vi.stubEnv("ASK_ACTS", "");
    expect(undoTurn(db, atButton, turn_id)).toMatchObject({ ok: true, kept: [] });
    expect(latestLiveReceipt(db, s.rfp.rfp_id)?.submission_receipt_id).toBe(receipt.submission_receipt_id);
    expect(rfpOf(db, s.rfp.rfp_id).submission_state).toBe(stateBefore);
    expect(added(db)!.trust_status).toBe(trustBefore);
    const reversals = events(db).slice(before + wrote.length);
    // The Library's own trust change is put back inside the receipt's reverse, so only the receipt's event names what it reverses.
    expect(reversals.map((e) => e.metadata.reverses).filter(Boolean)).toEqual(wrote.filter((e) => e.event_type === "submission.receipt_withdrawn").map((e) => e.event_id));
  });
});
