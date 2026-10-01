import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { importShipped, type ShippedPiece } from "./shipped";
import { countPastBids, toldBuyer } from "./past-bids";

const piece = (buyer: string, question: string, answer: string, extra: Partial<ShippedPiece> = {}): ShippedPiece => ({
  bid_key: `Utilities/${buyer}`, buyer, entity: "TSI", line_of_business: null, shipped_on: "2026-08-01", kind: "question", question, section: "", answer, file: `${buyer}/Final/TSI Response.docx`, ordinal: 1, ...extra,
});

function seed() {
  const db = openDb(":memory:");
  importShipped(db, [
    piece("Duke Energy", "Describe your TCPA compliance program.", "TSI scrubs every number against reassigned-number data before dialing.", { ordinal: 1 }),
    piece("Duke Energy", "Describe your staffing model.", "Dedicated agents in two US centers.", { ordinal: 2 }),
    piece("Springfield Water", "How do you keep TCPA consent records?", "Consent is stored with the account and audited monthly.", { shipped_on: "2026-03-02" }),
    piece("Denver Health", "Describe Epic integration.", "TSI works inside Epic Resolute work queues.", { bid_key: "Healthcare 1/Denver Health", entity: "TSI", shipped_on: "2026-05-01" }),
  ]);
  return db;
}

describe("Past bids, counted in full (D-154)", () => {
  it("counts every bid whose pieces mention all the words", () => {
    const r = countPastBids(seed(), { words: "TCPA" });
    expect(r.bids).toBe(2);
    expect(r.pieces).toBe(2);
    expect(r.list.map((b) => b.buyer)).toEqual(["Duke Energy", "Springfield Water"]);
    expect(r.by_outcome).toEqual({ unknown: 2 });
  });

  it("narrows by date and buyer", () => {
    const db = seed();
    expect(countPastBids(db, { words: "tcpa", since: "2026-06-01" }).bids).toBe(1);
    expect(countPastBids(db, { buyer: "denver" }).list[0].questions).toEqual(["Describe Epic integration."]);
  });

  it("returns everything said to one buyer", () => {
    const r = toldBuyer(seed(), "Duke Energy");
    expect(r.pieces).toBe(2);
    expect(r.bids).toBe(1);
  });

  it("takes the line of business from the bid's CRM record when the download lacks it", () => {
    const db = seed();
    const [rfp] = db.insert(S.rfp_opportunities).values({ rfp_name: "Water billing", issuer_name: "Springfield Water", line_of_business: "ARM" }).returning().all();
    db.update(S.shipped_answers).set({ rfp_id: rfp.rfp_id }).where(eq(S.shipped_answers.buyer, "Springfield Water")).run();
    const r = countPastBids(db, { line_of_business: "ARM" });
    expect(r.list.map((b) => [b.buyer, b.line_of_business])).toEqual([["Springfield Water", "ARM"]]);
  });
});
