import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import { rfp_opportunities, shipped_answers, submission_receipts, zoho_rfp_records } from "@/lib/domain/schema";
import { libraryTable } from "./downloads";
import { knownBuyers, sentBidsToAdd, setBidSkipped, SENT_BID_REVERSERS } from "./sent-bids";
import { workflow_events } from "@/lib/domain/schema";
import { desc } from "drizzle-orm";

/** D-566 PR B: which sent bids the Library does not have yet. */

function bid(db: Db, name: string, buyer: string, opts: { sent?: string | null; state?: "confirmed" | "not_started"; due?: string; lead?: string } = {}) {
  const r = db
    .insert(rfp_opportunities)
    .values({ rfp_name: name, issuer_name: buyer, line_of_business: "ARM", submission_state: opts.state ?? "confirmed", ...(opts.due ? { submission_deadline: opts.due } : {}) })
    .returning()
    .get();
  if (opts.sent !== null) db.insert(zoho_rfp_records).values({ zoho_record_id: `z-${name}`, rfp_id: r.rfp_id, submission_date: opts.sent ?? "2026-10-15", proposal_lead: opts.lead ?? null }).run();
  return r.rfp_id;
}

const piece = (rfp_id: string | null, buyer: string, shipped_on: string) => ({
  rfp_id,
  bid_key: `added:${buyer} ${shipped_on}`,
  buyer,
  shipped_on,
  kind: "question" as const,
  question: "Describe your hours.",
  section: "",
  answer_text: "Eight to eight.",
  piece_hash: `${buyer}${shipped_on}`,
  source_file: "proposal.docx",
  ordinal: 1,
});

describe("sentBidsToAdd", () => {
  it("lists bids sent since the Library was seeded that it does not have, the one to add soonest first", () => {
    const db = openDb(":memory:");
    bid(db, "Northfield collections", "Northfield Authority", { sent: "2026-10-01", lead: "Writer One" });
    bid(db, "Lakeview collections", "Lakeview Agency", { sent: "2026-11-02" });
    // Before the seed date: the export already holds it.
    bid(db, "Old bid", "Oldtown Agency", { sent: "2026-09-01" });
    // Not sent.
    bid(db, "Passed bid", "Passtown Agency", { state: "not_started" });
    // Added as a sent proposal. Recorded with a receipt in Signet: listed on the receipt's day until its final is added (zoom-out step 5).
    const added = bid(db, "Added bid", "Addtown Agency");
    db.insert(shipped_answers).values(piece(added, "Addtown Agency", "2026-10-15")).run();
    const receipted = bid(db, "Signet bid", "Signet Agency");
    db.insert(submission_receipts).values({ rfp_id: receipted, submitted_at: "2026-10-15T12:00:00.000Z", submission_method: "portal", submitted_by: "writer.one", confirmation_type: "portal_screen", evidence_references: [], shipped_response_item_ids: [], delivery_status: "submitted" }).run();
    // Sent in Signet with no CRM record: its due date stands in.
    bid(db, "Intake bid", "Intake Agency", { sent: null, due: "2026-10-20T17:00:00.000Z" });

    // D-641: each is added within a week of the send; the day the oldest falls due comes first.
    expect(sentBidsToAdd(db, { now: new Date("2026-11-05T12:00:00.000Z") }).map((b) => [b.rfp_name, b.sent_on, b.lead, b.signet, b.add_by, b.late])).toEqual([
      ["Northfield collections", "2026-10-01", "Writer One", false, "2026-10-08", "Late 28 days"],
      ["Signet bid", "2026-10-15", null, true, "2026-10-22", "Late 14 days"],
      ["Intake bid", "2026-10-20", null, false, "2026-10-27", "Late 9 days"],
      ["Lakeview collections", "2026-11-02", null, false, "2026-11-09", null],
    ]);
  });

  it("counts a receipt recorded in the evening on the team's day, not the next UTC day", () => {
    const db = openDb(":memory:");
    const id = bid(db, "Evening bid", "Evening Agency", { sent: null });
    db.insert(submission_receipts).values({ rfp_id: id, submitted_at: "2026-10-16T01:30:00.000Z", submission_method: "portal", submitted_by: "writer.one", confirmation_type: "portal_screen", evidence_references: [], shipped_response_item_ids: [], delivery_status: "submitted" }).run();
    expect(sentBidsToAdd(db)).toMatchObject([{ sent_on: "2026-10-15", add_by: "2026-10-22" }]);
  });

  it("says a proposal added under another spelling of the buyer may be the bid", () => {
    const db = openDb(":memory:");
    bid(db, "Northfield collections", "Northfield County Treasurer", { sent: "2026-10-01" });
    db.insert(shipped_answers).values(piece(null, "Northfield Treasurer", "2026-10-03")).run();
    expect(sentBidsToAdd(db)).toMatchObject([{ rfp_name: "Northfield collections", maybe: { buyer: "Northfield Treasurer", sent_on: "2026-10-03" } }]);
  });

  it("puts each bid in the From RFPs download, and offers every buyer once", () => {
    const db = openDb(":memory:");
    bid(db, "Northfield collections", "Northfield Authority", { sent: "2026-10-01", lead: "Writer One" });
    bid(db, "Second Northfield bid", " Northfield Authority ", { state: "not_started" });
    const rows = libraryTable(db, "inbox").rows.filter((r) => r.kind === "Sent bid to add");
    expect(rows).toMatchObject([{ question: "Northfield collections", from: "Northfield Authority", by: "Writer One", at: "2026-10-01" }]);
    expect(knownBuyers(db)).toEqual(["Northfield Authority"]);
  });

  it("skips a bid off the list, puts it back, and Undo takes a skip back", () => {
    const db = openDb(":memory:");
    const id = bid(db, "Northfield collections", "Northfield Authority", { sent: "2026-10-01" });
    const who = { actor_id: "writer.one", correlation_id: "c-1", via: "button" as const };
    expect(setBidSkipped(db, who, { rfp_id: id, skip: true, note: "Lost; nothing to reuse." })).toMatchObject({ ok: true });
    expect(sentBidsToAdd(db)).toEqual([]);
    expect(setBidSkipped(db, who, { rfp_id: id, skip: true })).toMatchObject({ ok: false, message: "“Northfield collections” is skipped already." });
    expect(setBidSkipped(db, { ...who, correlation_id: "c-2" }, { rfp_id: id, skip: false })).toMatchObject({ ok: true });
    expect(sentBidsToAdd(db).map((b) => b.rfp_id)).toEqual([id]);

    // Undo this turn: the reverser writes the opposite event, naming the one it takes back.
    setBidSkipped(db, { ...who, correlation_id: "c-3" }, { rfp_id: id, skip: true });
    const skip = db.select().from(workflow_events).orderBy(desc(workflow_events.sequence)).get()!;
    expect(SENT_BID_REVERSERS["library.sent_bid_skipped"](db, skip, { principal: { ...who, correlation_id: "c-4" } as never, undoes_turn: "c-3" })).toEqual({ ok: true });
    expect(sentBidsToAdd(db).map((b) => b.rfp_id)).toEqual([id]);
    // That skip is no longer the bid's newest, so a second way back does nothing.
    expect(SENT_BID_REVERSERS["library.sent_bid_skipped"](db, skip, { principal: { ...who, correlation_id: "c-5" } as never, undoes_turn: "c-3" })).toMatchObject({ ok: false });
  });
});
