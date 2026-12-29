import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { insertReceipt } from "@/lib/export/receipts";
import { deleteRfp } from "@/lib/rfp/delete";
import { deleteContentItem } from "./delete";
import { asShown, decideCandidate, inboxReadEstimate, libraryInbox, readInboxMatches, type InboxJudge } from "./inbox";
import { judgePromptHash } from "@/lib/ai-gateway/judge";
import type { JudgeResult } from "@/lib/ai-gateway/contracts";
import { importShipped, matchBid, matchKind, repeatsWording, RESPONSIVE_FROZEN_ON, shippedEvidence, trueAsOf, WordingIndex, type ShippedPiece } from "./shipped";

const LICENSES =
  "TSI maintains collection agency licenses and registrations in every state that requires them, tracked by a dedicated licensing team that renews each one before it lapses and reports status to compliance every month.";
const SECURITY =
  "Client data is encrypted at rest and in transit, access is granted by role and reviewed every quarter, and the security team monitors the environment around the clock with alerts routed to an on call analyst.";

function entry(db: Db, title: string, body: string, updated = "2026-03-01") {
  return db
    .insert(S.content_items)
    .values({ title, content_type: "atomic_answer", content_text_or_reference: body, content_hash: `h-${title}`, origin: "responsive_export", origin_ref: `R-${title}`, metadata: { responsive_updated: updated } })
    .returning()
    .get();
}

function piece(bid: string, answer: string, extra: Partial<ShippedPiece> = {}): ShippedPiece {
  return { bid_key: `Government/${bid}`, buyer: bid, entity: "TSI", line_of_business: null, shipped_on: "2026-08-01", kind: "question", question: `Q for ${bid}`, section: "", answer, file: `${bid}/Final/TSI Response.docx`, ordinal: 1, ...extra };
}

describe("an entry's true-as-of date", () => {
  it("reads the export's date, but never past the day Responsive stopped being edited", () => {
    expect(trueAsOf({ created_at: "2026-09-24T00:00:00Z", metadata: { responsive_updated: "2026-03-14T10:00:00" } }, null)).toBe("2026-03-14");
    expect(trueAsOf({ created_at: "2026-09-24T00:00:00Z", metadata: { responsive_updated: "2026-08-20" } }, null)).toBe(RESPONSIVE_FROZEN_ON);
  });
  it("takes a later edit in the app, and falls back to when the entry was made", () => {
    expect(trueAsOf({ created_at: "2026-09-24T00:00:00Z", metadata: { responsive_updated: "2026-03-14" } }, "2026-09-28T12:00:00Z")).toBe("2026-09-28");
    expect(trueAsOf({ created_at: "2026-09-24T00:00:00Z", metadata: {} }, null)).toBe("2026-09-24");
  });
});

describe("matching a piece to the Library", () => {
  it("finds the entry sharing the most wording", () => {
    const index = new WordingIndex([
      { content_item_id: "lic", text: LICENSES },
      { content_item_id: "sec", text: SECURITY },
    ]);
    expect(index.best(LICENSES)).toEqual({ content_item_id: "lic", share: 1 });
    const reworded = "Every state that needs it: TSI maintains collection agency licenses and registrations in every state that requires them, with renewals handled by our licensing staff.";
    const m = index.best(reworded)!;
    expect(m.content_item_id).toBe("lic");
    expect(m.share).toBeGreaterThan(0.3);
    expect(m.share).toBeLessThan(0.8);
    expect(index.best("Nothing in common with any answer at all here today.")).toBeNull();
  });
  it("calls a rewording newer only when it was sent after the entry was written", () => {
    expect(matchKind(0.9, "2026-08-01", "2026-03-01", false)).toBe("same");
    expect(matchKind(0.5, "2026-08-01", "2026-03-01", true)).toBe("newer");
    expect(matchKind(0.5, "2026-02-01", "2026-03-01", true)).toBe("older");
    expect(matchKind(0.1, "2026-08-01", "2026-03-01", true)).toBe("new");
    // D-597: shared wording under another question is a new answer.
    expect(matchKind(0.5, "2026-08-01", "2026-03-01", false)).toBe("new");
  });
  it("never calls a piece that changes a figure a repeat", () => {
    const three = "TSI has served the county for three years, with a dedicated team of 12 collectors and a recovery rate above the national average every quarter since the contract began.";
    const seven = three.replace("three years", "seven years");
    expect(repeatsWording(three, three)).toBe(true);
    expect(repeatsWording(seven, three)).toBe(false);
    expect(repeatsWording(three.replace("12", "15"), three)).toBe(false);
    // An excerpt that leaves a figure out still repeats the entry.
    expect(repeatsWording(three.split(", with")[0] + ", with a dedicated team of collectors and a recovery rate above the national average every quarter.", three)).toBe(true);
    expect(matchKind(0.9, "2026-08-01", "2026-03-01", false, true)).toBe("newer");
    expect(matchKind(0.9, "2026-02-01", "2026-03-01", false, true)).toBe("older");

    const db = openDb(":memory:");
    const e = entry(db, "Years serving the county", three);
    const r = importShipped(db, [piece("City of Springfield", seven)]);
    expect(r.by_match).toMatchObject({ same: 0, newer: 1 });
    expect(db.select().from(S.shipped_answers).all()[0]).toMatchObject({ match: "newer", content_item_id: e.content_item_id });
  });
});

describe("importing shipped pieces (D-152)", () => {
  it("matches bids to the CRM's record and pieces to entries, counts evidence, and reruns in place", () => {
    const db = openDb(":memory:");
    const lic = entry(db, "Licenses", LICENSES);
    const won = db.insert(S.rfp_opportunities).values({ rfp_name: "Collections", issuer_name: "City of Springfield", lifecycle_state: "won_closed", submission_deadline: "2026-07-20T16:00:00.000Z" }).returning().get();
    db.insert(S.outcome_records).values({ rfp_id: won.rfp_id, final_outcome: "won" }).run();
    // A record for the same buyer two years earlier is a different bid.
    db.insert(S.rfp_opportunities).values({ rfp_name: "Old", issuer_name: "City of Springfield", lifecycle_state: "lost_closed", submission_deadline: "2024-07-20T16:00:00.000Z" }).run();

    const pieces = [
      piece("City of Springfield", LICENSES),
      piece("Springfield Water", LICENSES, { shipped_on: "2026-05-01" }),
      piece("Springfield Water", "TSI will meet with Springfield Water every Tuesday to review the inventory, the escalations and the next week's plan."),
    ];
    const r = importShipped(db, pieces);
    expect(r).toMatchObject({ added: 3, bids: 2, bids_matched: 1, by_match: { same: 2, newer: 0, older: 0, new: 1 } });
    expect(matchBid(db, "City of Springfield", "2026-08-01")).toBe(won.rfp_id);

    const ev = shippedEvidence(db).get(lic.content_item_id);
    expect(ev).toEqual({ bids: 2, won: 1, last_shipped: "2026-08-01" });
    // The entry itself is untouched.
    expect(db.select().from(S.content_items).all()[0].content_text_or_reference).toBe(LICENSES);

    const again = importShipped(db, pieces);
    expect(again).toMatchObject({ added: 0, updated: 3 });
    expect(db.select().from(S.workflow_events).all().filter((e) => e.event_type === "content.shipped_imported")).toHaveLength(2);
  });

  it("D-613: credits an entry only for the current version's approval, not an approved version replaced since", () => {
    const db = openDb(":memory:");
    const lic = entry(db, "Licenses", LICENSES);
    const sec = entry(db, "Security", SECURITY);
    const bid = db.insert(S.rfp_opportunities).values({ rfp_name: "Collections", issuer_name: "City of Springfield", lifecycle_state: "awaiting_outcome", submission_deadline: "2026-07-20T16:00:00.000Z" }).returning().get();
    const q = db.insert(S.requirements).values({ rfp_id: bid.rfp_id, requirement_text: "Q", normalized_requirement: "q", category: "general" }).returning().get();
    db.insert(S.response_items).values({ rfp_id: bid.rfp_id, requirement_id: q.requirement_id, version: 1, response_text: LICENSES, status: "approved", source_content_item_ids: [lic.content_item_id] }).run();
    db.insert(S.response_items).values({ rfp_id: bid.rfp_id, requirement_id: q.requirement_id, version: 2, response_text: SECURITY, status: "drafted", source_content_item_ids: [sec.content_item_id] }).run();
    expect(shippedEvidence(db).size).toBe(0);
    db.insert(S.response_items).values({ rfp_id: bid.rfp_id, requirement_id: q.requirement_id, version: 3, response_text: SECURITY, status: "approved", source_content_item_ids: [sec.content_item_id] }).run();
    expect([...shippedEvidence(db).keys()]).toEqual([sec.content_item_id]);
  });

  it("D-630: credits the entry the sent version cited, though a newer approved version cites another", () => {
    const db = openDb(":memory:");
    const lic = entry(db, "Licenses", LICENSES);
    const sec = entry(db, "Security", SECURITY);
    const bid = db.insert(S.rfp_opportunities).values({ rfp_name: "Collections", issuer_name: "City of Springfield", lifecycle_state: "awaiting_outcome", submission_deadline: "2026-07-20T16:00:00.000Z" }).returning().get();
    const q = db.insert(S.requirements).values({ rfp_id: bid.rfp_id, requirement_text: "Q", normalized_requirement: "q", category: "general" }).returning().get();
    const v1 = db.insert(S.response_items).values({ rfp_id: bid.rfp_id, requirement_id: q.requirement_id, version: 1, response_text: LICENSES, status: "approved", source_content_item_ids: [lic.content_item_id] }).returning().get();
    insertReceipt(db, { rfp_id: bid.rfp_id, submitted_at: "2026-07-20T15:00:00.000Z", submission_method: "portal", submitted_by: "admin-1", confirmation_type: "portal_email", shipped_response_item_ids: [v1.response_item_id], delivery_status: "submitted" });
    // Written after the bid went out, for the Library: v1 is still what this bid sent.
    db.insert(S.response_items).values({ rfp_id: bid.rfp_id, requirement_id: q.requirement_id, version: 2, response_text: SECURITY, status: "approved", source_content_item_ids: [sec.content_item_id] }).run();
    expect([...shippedEvidence(db).keys()]).toEqual([lic.content_item_id]);
  });

  it("keeps what was sent when its entry is deleted, and stops counting it", () => {
    const db = openDb(":memory:");
    const lic = entry(db, "Licenses", LICENSES);
    importShipped(db, [piece("City of Springfield", LICENSES)]);
    expect(deleteContentItem(db, { content_item_id: lic.content_item_id, confirm: "delete", actor_id: "nikki.parker" }, null).ok).toBe(true);
    const rows = db.select().from(S.shipped_answers).all();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ content_item_id: null, match: null });
    expect(shippedEvidence(db).size).toBe(0);
  });

  it("keeps what was sent when its bid's RFP is deleted, unlinked", () => {
    const db = openDb(":memory:");
    entry(db, "Licenses", LICENSES);
    const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "Collections", issuer_name: "City of Springfield", lifecycle_state: "won_closed", submission_deadline: "2026-07-20T16:00:00.000Z" }).returning().get();
    importShipped(db, [piece("City of Springfield", LICENSES)]);
    expect(db.select().from(S.shipped_answers).all()[0].rfp_id).toBe(rfp.rfp_id);
    expect(deleteRfp(db, { rfp_id: rfp.rfp_id, confirm: "delete", actor_id: "nikki.parker" }, null)).toMatchObject({ ok: true });
    expect(db.select().from(S.shipped_answers).all()).toMatchObject([{ rfp_id: null }]);
  });
});

/** The interchangeable read, stored the way the real adapter stores it, for every rewording still unread. */
async function read(db: Db, p: number) {
  const judge: InboxJudge = async (state, questions): Promise<JudgeResult> => {
    const answers = questions.map((q) => ({ kind: "noul" as const, id: q.id, probability: p }));
    db.insert(S.ai_runs).values({ correlation_id: "c", task_id: "JUDGE", task_version: "1", kind: "judge", provider: "openai", model_id: "judge", judge_adapter: "typesafe", prompt_hash: judgePromptHash(state, questions), schema_version: "1", status: "ok", output: { answers } }).run();
    return { adapter: "typesafe", calibrated: true, ai_run_id: "r", usage: { input_tokens: 0, output_tokens: 0, cost_usd: 0, latency_ms: 1 }, answers };
  };
  return readInboxMatches(db, judge, "c");
}
const LICENSE_Q = { question: "Describe the licenses TSI holds." };

describe("shipped rewordings in the Inbox (D-156)", () => {
  const REWORDED = "TSI maintains collection agency licenses and registrations in every state that requires them, and our licensing staff renew each one at least sixty days before it lapses.";

  it("offers the latest rewording sent after the entry was last true, as its next version", async () => {
    const db = openDb(":memory:");
    const lic = entry(db, "Licenses", LICENSES);
    importShipped(db, [
      piece("Springfield Water", REWORDED, { shipped_on: "2026-05-01", ...LICENSE_Q }),
      piece("Shelbyville", REWORDED + " Status goes to compliance monthly.", { shipped_on: "2026-08-01", ...LICENSE_Q }),
      // Sent before the entry was written: older, never offered.
      piece("Ogdenville", REWORDED, { shipped_on: "2026-01-15", ...LICENSE_Q }),
    ]);
    // D-597: until it is read, the rewording waits as unread, never as a new answer.
    expect(libraryInbox(db).unread).toBe(1);
    expect(await read(db, 0.95)).toMatchObject({ read: 1, failed: 0 });
    const open = libraryInbox(db).open.filter((c) => c.source === "shipped_answer");
    expect(open).toHaveLength(1);
    expect(open[0]).toMatchObject({ kind: "revise", rfp_id: null, rfp_name: "Shelbyville", at: "2026-08-01", match: { content_item_id: lic.content_item_id } });
    expect(asShown(open[0]).parts?.some((p) => p.kind === "add")).toBe(true);

    const r = decideCandidate(db, { candidate_id: open[0].id, decision: { as: "update" }, actor_id: "nikki.parker" });
    expect(r).toMatchObject({ ok: true });
    // The entry is now newer than every bid, so nothing else is offered for it.
    expect(libraryInbox(db).open.filter((c) => c.source === "shipped_answer")).toHaveLength(0);
  });

  it("drops a rewording once it is dismissed, and never offers a retired entry's", async () => {
    const db = openDb(":memory:");
    entry(db, "Licenses", LICENSES);
    importShipped(db, [piece("Shelbyville", REWORDED, LICENSE_Q)]);
    await read(db, 0.95);
    const [c] = libraryInbox(db).open.filter((x) => x.source === "shipped_answer");
    expect(decideCandidate(db, { candidate_id: c.id, decision: { as: "dismiss", note: "Written for this client only" }, actor_id: "nikki.parker" })).toMatchObject({ ok: true });
    expect(libraryInbox(db).open.filter((x) => x.source === "shipped_answer")).toHaveLength(0);

    const db2 = openDb(":memory:");
    entry(db2, "Licenses", LICENSES);
    importShipped(db2, [piece("Shelbyville", REWORDED, LICENSE_Q)]);
    db2.update(S.content_items).set({ trust_status: "archived" }).run();
    expect(libraryInbox(db2).open.filter((x) => x.source === "shipped_answer")).toHaveLength(0);
  });
});

describe("a sent answer is an entry's next version only when it answers the entry's question (D-597)", () => {
  // A benefits answer that carries the compliance entry's boilerplate word for word.
  const BENEFITS = `${LICENSES} Employees receive medical, dental and vision coverage, paid time off and a retirement plan with a company match.`;

  it("records shared wording under another question as a new answer, never offered or counted as sent with the entry", async () => {
    const db = openDb(":memory:");
    const lic = entry(db, "Licenses", LICENSES);
    importShipped(db, [piece("Shelbyville", BENEFITS, { question: "Describe the employee benefits package offered to collectors." })]);
    expect(db.select().from(S.shipped_answers).get()).toMatchObject({ match: "new", content_item_id: null });
    expect(shippedEvidence(db).get(lic.content_item_id)).toBeUndefined();
    expect(libraryInbox(db).open.filter((c) => c.source === "shipped_answer")).toHaveLength(0);
  });

  it("reads a section's heading as its question, so shared boilerplate under another heading is not an update", () => {
    const db = openDb(":memory:");
    entry(db, "Licenses", LICENSES);
    importShipped(db, [piece("Shelbyville", BENEFITS, { kind: "section", question: "", section: "Employee Benefits" })]);
    expect(db.select().from(S.shipped_answers).get()?.match).toBe("new");
    importShipped(db, [piece("Ogdenville", "TSI maintains collection agency licenses and registrations in every state that requires them, and our licensing staff renew each one at least sixty days before it lapses.", { kind: "section", question: "", section: "State Licenses" })]);
    expect(db.select().from(S.shipped_answers).all().map((r) => r.match).sort()).toEqual(["new", "newer"]);
  });

  const REWORDED = "TSI maintains collection agency licenses and registrations in every state that requires them, and our licensing staff renew each one at least sixty days before it lapses.";
  const shipped = (db: Db) => libraryInbox(db).open.filter((c) => c.source === "shipped_answer");

  it("offers a rewording as Update only on the read that it is the same answer", async () => {
    // No read: counted as unread, read by Check which are the same answer, and not offered as anything else.
    const unread = openDb(":memory:");
    entry(unread, "Licenses", LICENSES);
    importShipped(unread, [piece("Shelbyville", REWORDED, LICENSE_Q)]);
    expect(unread.select().from(S.shipped_answers).get()?.match).toBe("newer");
    expect(libraryInbox(unread).unread).toBe(1);
    expect(shipped(unread).every((c) => c.kind === "revise" && c.match?.same === null)).toBe(true);
    expect(inboxReadEstimate(unread).calls).toBe(1);

    // Read as the same answer: offered as Update.
    await read(unread, 0.95);
    expect(libraryInbox(unread).unread).toBe(0);
    expect(shipped(unread)).toEqual([expect.objectContaining({ kind: "revise", match: expect.objectContaining({ same: 0.95 }) })]);

    // Read as another answer: not offered.
    const other = openDb(":memory:");
    entry(other, "Licenses", LICENSES);
    importShipped(other, [piece("Shelbyville", REWORDED, LICENSE_Q)]);
    await read(other, 0.2);
    expect(shipped(other)).toHaveLength(0);
    expect(libraryInbox(other).unread).toBe(0);
  });

  it("matches a piece to the closest entry that answers its question, not the closest wording overall", () => {
    const db = openDb(":memory:");
    const lic = entry(db, "Licenses", LICENSES);
    // Carries more of the benefits entry's words, but answers the licenses question.
    entry(db, "Employee benefits", `TSI maintains collection agency licenses and registrations in every state that requires them, and our licensing staff renew each one. Employees receive medical, dental and vision coverage, paid time off and a retirement plan with a company match.`);
    importShipped(db, [piece("Shelbyville", REWORDED.replace("sixty", "ninety"), LICENSE_Q)]);
    expect(db.select().from(S.shipped_answers).get()).toMatchObject({ match: "newer", content_item_id: lic.content_item_id });
  });
});
