import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import { accounts, content_item_versions, content_items, people, requirements, response_items, rfp_opportunities, shipped_answers, submission_receipts } from "@/lib/domain/schema";
import { ensureFts, reindexAll } from "@/lib/retrieve/fts";
import { contentHash } from "@/lib/retrieve/import";
import type { Principal } from "@/lib/actions/principal";
import { finalPairs, offerFinal, rfpsWithFinal } from "./final-pairs";
import { undoCandidateBatch } from "./inbox-decide";
import { sentBidsToAdd } from "./sent-bids";
import { decideCandidate, libraryInbox } from "./inbox";
import { inboxBids } from "./inbox-bids";
import { bidRow } from "./inbox-bid-name";
import { ADDED_BID_PREFIX } from "./proposal-upload";
import { importShipped, type ShippedPiece } from "./shipped";

const KEPT = "TSI keeps every call recording for seven years in an encrypted archive, and a supervisor reviews a sample of five calls for each agent every week.";
const SENT_B = "TSI trains every new collector for three weeks before the first live call, covering the FDCPA, Regulation F and the client's own scripts.";
const WORD_B = "TSI trains every new collector for four weeks before the first live call, covering the FDCPA, Regulation F, state licensing rules and the client's own scripts and escalation paths.";
const SENT_C = "TSI reports to each client monthly with recovery rates, contact rates and complaint counts, and meets the client every quarter to review the trends.";
const NEW_D = "TSI assigns each client a named account manager who answers within one business day and joins every quarterly review in person or by video.";

const QA = "How long do you keep call recordings, and how are they reviewed?";
const QB = "Describe the training a new collector receives before working accounts.";
const QC = "Describe your client reporting and review meetings.";
const QD = "Who is the client's main point of contact?";

function seed(db: Db) {
  ensureFts(db);
  const writer = db.insert(people).values({ name: "Lee Rivera" }).returning().get();
  db.insert(accounts).values({ person_id: writer.person_id, actor_id: "lee.rivera", role: "writer" }).run();
  const rfp = db.insert(rfp_opportunities).values({ rfp_name: "Lakeshore Health collections", issuer_name: "Lakeshore Health", line_of_business: "ARM", lifecycle_state: "submitted" }).returning().get();
  const q = (i: number, text: string) => db.insert(requirements).values({ rfp_id: rfp.rfp_id, ordinal: i, requirement_text: text, normalized_requirement: text.toLowerCase(), category: "operations", source_label: `4.${i + 1}` }).returning().get();
  const answer = (req: { requirement_id: string }, text: string) =>
    db.insert(response_items).values({ rfp_id: rfp.rfp_id, requirement_id: req.requirement_id, response_text: text, status: "approved", owner_approved_by: "lee.rivera", owner_approved_at: "2026-11-20T15:00:00Z", source_content_item_ids: [] }).returning().get();
  const [a, b, c] = [answer(q(0, QA), KEPT), answer(q(1, QB), SENT_B), answer(q(2, QC), SENT_C)];
  return { rfp, a, b, c };
}

function receipt(db: Db, rfp_id: string, ids: string[]) {
  db.insert(submission_receipts).values({ rfp_id, submitted_at: "2026-12-01T12:00:00.000Z", submission_method: "portal", submitted_by: "lee.rivera", confirmation_type: "portal_screen", evidence_references: [], shipped_response_item_ids: ids, delivery_status: "submitted" }).run();
}

/** The final as the team submitted it from Word: A as sent, B changed, and D added. */
function final(db: Db, rfp_id: string) {
  const piece = (ordinal: number, question: string, answer: string): ShippedPiece => ({
    bid_key: `${ADDED_BID_PREFIX}lakeshore health|2026-12-01`,
    rfp_id,
    buyer: "Lakeshore Health",
    entity: null,
    line_of_business: "ARM",
    shipped_on: "2026-12-01",
    kind: "question",
    question,
    section: "",
    answer,
    file: "Lakeshore final.docx",
    ordinal,
  });
  importShipped(db, [piece(0, QA, KEPT), piece(1, QB, WORD_B), piece(2, QD, NEW_D)], { actor_type: "user", actor_id: "lee.rivera" });
}

const PAT: Principal = { person_id: "p-pat", actor_id: "lee.rivera", role: "writer", via: "button", correlation_id: "undo-1" };

const offered = (db: Db) => libraryInbox(db).open.map((c) => ({ text: c.text, changed: !!c.changed_in_word, source: c.source }));

describe("a Signet bid's final against what the bid sent (zoom-out step 5)", () => {
  it("offers each question once: the Word change replaces the sent version, a repeat is not offered again, a new answer is new", () => {
    for (const order of ["receipt first", "final first"] as const) {
      const db = openDb(":memory:");
      const { rfp, a, b, c } = seed(db);
      if (order === "receipt first") receipt(db, rfp.rfp_id, [a.response_item_id, b.response_item_id, c.response_item_id]);
      final(db, rfp.rfp_id);
      if (order === "final first") receipt(db, rfp.rfp_id, [a.response_item_id, b.response_item_id, c.response_item_id]);

      const pairs = finalPairs(db, [rfp.rfp_id]).get(rfp.rfp_id)!;
      expect(pairs.pairs.map((p) => [p.requirement_id, p.changed]), order).toEqual([
        [a.requirement_id, false],
        [b.requirement_id, true],
      ]);
      expect(pairs.unpaired, order).toHaveLength(1);

      const texts = offered(db);
      expect(texts.map((t) => t.text).sort(), order).toEqual([KEPT, NEW_D, SENT_C, WORD_B].sort());
      expect(texts.find((t) => t.text === WORD_B), order).toMatchObject({ changed: true, source: "shipped_answer" });
      expect(texts.find((t) => t.text === NEW_D)?.changed, order).toBe(false);
      expect(texts.find((t) => t.text === KEPT)?.source, order).toBe("approved_answer");
    }
  });

  it("brings the sent versions back when the final is taken away", () => {
    const db = openDb(":memory:");
    const { rfp, a, b, c } = seed(db);
    receipt(db, rfp.rfp_id, [a.response_item_id, b.response_item_id, c.response_item_id]);
    final(db, rfp.rfp_id);
    db.delete(shipped_answers).where(eq(shipped_answers.rfp_id, rfp.rfp_id)).run();
    expect(offered(db).map((t) => t.text).sort()).toEqual([KEPT, SENT_B, SENT_C].sort());
  });

  it("offers a Word change to an answer the carry already took as the entry's next version (Code MUST 1)", () => {
    const db = openDb(":memory:");
    const { rfp, a, b, c } = seed(db);
    const entry = db
      .insert(content_items)
      .values({ title: QB, content_type: "atomic_answer", content_text_or_reference: SENT_B, content_hash: contentHash("training", SENT_B), origin: "responsive_export", trust_status: "approved_trusted", domain_tags: [], metadata: { responsive_updated: "2026-05-01" }, version: 2 })
      .returning()
      .get();
    // At the receipt the carry wrote B's sent version into the entry, after the day the bid was sent.
    db.insert(content_item_versions).values({ content_item_id: entry.content_item_id, version: 2, title: QB, body: SENT_B, content_hash: contentHash("training", SENT_B), actor_id: "lee.rivera", via: "app", related_object_id: b.response_item_id, created_at: "2026-12-02T09:00:00.000Z" }).run();
    reindexAll(db);
    receipt(db, rfp.rfp_id, [a.response_item_id, b.response_item_id, c.response_item_id]);
    final(db, rfp.rfp_id);
    const piece = db.select().from(shipped_answers).where(eq(shipped_answers.answer_text, WORD_B)).get()!;
    expect(piece.match).toBe("newer");
    expect(piece.content_item_id).toBe(entry.content_item_id);
    const card = libraryInbox(db).open.find((x) => x.text === WORD_B)!;
    expect(card).toMatchObject({ kind: "revise", changed_in_word: true });
    expect(card.match?.content_item_id).toBe(entry.content_item_id);
  });

  it("asks for the final until it is added, and one Undo of the add brings the sent versions and the ask back (Design MUST 2)", () => {
    const db = openDb(":memory:");
    const { rfp, a, b, c } = seed(db);
    receipt(db, rfp.rfp_id, [a.response_item_id, b.response_item_id, c.response_item_id]);
    const listed = () => sentBidsToAdd(db).filter((x) => x.rfp_id === rfp.rfp_id).map((x) => x.signet);
    expect(listed()).toEqual([true]);

    final(db, rfp.rfp_id);
    const added = offerFinal(db, { rfp_id: rfp.rfp_id, bid_key: `${ADDED_BID_PREFIX}lakeshore health|2026-12-01`, file: "Lakeshore final.docx", actor_id: "lee.rivera", via: null });
    expect(added.line).toBe("1 of 3 answers changed in Word. It is in From RFPs. 1 could not be matched with what you submitted. It is in From RFPs as new.");
    expect(rfpsWithFinal(db).has(rfp.rfp_id)).toBe(true);
    expect(listed()).toEqual([]);
    // Design MUST: the final's answers and the bid's own are one row in From RFPs, under the RFP's name.
    expect(inboxBids(libraryInbox(db).open).map((x) => [x.key, x.name, x.sent_at])).toEqual([[rfp.rfp_id, rfp.rfp_name, "2026-12-01"]]);
    expect(bidRow(db, `bid:${ADDED_BID_PREFIX}lakeshore health|2026-12-01`)).toBe(rfp.rfp_id);

    const undo = undoCandidateBatch(db, PAT, { batch_id: added.batch_id! });
    expect(undo.ok).toBe(true);
    expect(rfpsWithFinal(db).has(rfp.rfp_id)).toBe(false);
    expect(offered(db).map((t) => t.text).sort()).toEqual([KEPT, SENT_B, SENT_C].sort());
    expect(listed()).toEqual([true]);
  });
});

describe("a Signet bid's final with no receipt (D-644)", () => {
  it("offers only the answers the final holds, each once, and a receipt recorded later keeps decisions and offers each open one once (Code MUSTs 1 and 3)", () => {
    const db = openDb(":memory:");
    const { rfp, a, b, c } = seed(db);
    // The final holds A as sent, B changed in Word, and D new. C was approved but left out of the submission.
    final(db, rfp.rfp_id);

    const before = offered(db);
    expect(before.map((t) => t.text).sort()).toEqual([KEPT, NEW_D, WORD_B].sort());
    expect(before.find((t) => t.text === KEPT)?.source).toBe("approved_answer");

    const kept = libraryInbox(db).open.find((x) => x.text === KEPT)!;
    expect(kept.id).toBe(`response_item:${a.response_item_id}`);
    expect(decideCandidate(db, { candidate_id: kept.id, decision: { as: "new" }, actor_id: "lee.rivera" }).ok).toBe(true);

    receipt(db, rfp.rfp_id, [a.response_item_id, b.response_item_id, c.response_item_id]);
    const after = offered(db).map((t) => t.text);
    expect(after.sort()).toEqual([NEW_D, SENT_C, WORD_B].sort());
  });

  it("withdraws the final's offer when the final is taken away", () => {
    const db = openDb(":memory:");
    const { rfp } = seed(db);
    final(db, rfp.rfp_id);
    db.delete(shipped_answers).where(eq(shipped_answers.rfp_id, rfp.rfp_id)).run();
    expect(offered(db)).toEqual([]);
  });

  it("names a changed piece by the bid's own question when the pair is close, and the piece keeps the final's words (Code SHOULD C)", () => {
    const db = openDb(":memory:");
    const { rfp } = seed(db);
    const short = "b. Describe the training a new collector receives before working accounts.";
    importShipped(
      db,
      [{ bid_key: `${ADDED_BID_PREFIX}lakeshore health|2026-12-01`, rfp_id: rfp.rfp_id, buyer: "Lakeshore Health", entity: null, line_of_business: "ARM", shipped_on: "2026-12-01", kind: "question", question: short, section: "", answer: WORD_B, file: "Lakeshore final.docx", ordinal: 0 }],
      { actor_type: "user", actor_id: "lee.rivera" },
    );
    const card = libraryInbox(db).open.find((x) => x.text === WORD_B)!;
    expect(card.question).toBe(QB);
    // The piece itself keeps the final's words, so the read can always be traced back.
    expect(db.select().from(shipped_answers).where(eq(shipped_answers.answer_text, WORD_B)).get()!.question).toBe(short);
  });
});
