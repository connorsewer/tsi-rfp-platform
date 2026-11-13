import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import { proposed_changes, requirements, rfp_opportunities } from "@/lib/domain/schema";
import { answerCellTwins, removeAnswerCellTwins } from "./answer-cell-twins";
import { REMOVED_STATUS } from "./outline";

function seed() {
  const db = openDb(":memory:");
  const rfp = db.insert(rfp_opportunities).values({ rfp_name: "Twins RFP", issuer_name: "Buyer", lifecycle_state: "drafting", submission_deadline: "2099-01-01T00:00:00.000Z" }).returning().get();
  const row = (ordinal: number, text: string, cell: string, label: string, checksum: string | null = "book-a") =>
    db.insert(requirements).values({ rfp_id: rfp.rfp_id, ordinal, requirement_text: text, normalized_requirement: text.toLowerCase(), category: "general", source_label: label, response_type: "narrative", answer_slot: { sheet: "1.Bidder", cell, ...(checksum ? { checksum } : {}) } }).returning().get();
  const contact = row(1, "1\tPlease identify one individual.\tContact Person", "H7", "#25");
  const title = row(2, "1\tPlease identify one individual.\tPosition Title", "H8", "#26");
  const contactAgain = row(40, "1\tPlease identify one individual.\tContact Person", "H7", "#62");
  const titleAgain = row(41, "1\tPlease identify  one individual.\tPosition Title", "H8", "#63");
  const other = row(42, "Something else in the same cell.", "H8", "#64");
  // Another of the buyer's workbooks, with the same sheet, cell and words: its own question, never a twin.
  row(43, "1\tPlease identify one individual.\tContact Person", "H7", "#65", "book-b");
  // A row read before D-451, with no checksum and no file to tell: it is never a twin either.
  row(44, "1\tPlease identify one individual.\tContact Person", "H7", "#66", null);
  return { db, rfp_id: rfp.rfp_id, contact, title, contactAgain, titleAgain, other };
}

describe("a question a read listed twice for one answer cell", () => {
  it("keeps the first, finds the twin with the same words only, and takes it off the list as Remove does", () => {
    const { db, rfp_id, contact, title, contactAgain, titleAgain } = seed();
    expect(answerCellTwins(db, rfp_id).map((t) => [t.cell, t.kept.label, t.twin.label, t.stays])).toEqual([
      ["1.Bidder!H7", "#25", "#62", null],
      ["1.Bidder!H8", "#26", "#63", null],
    ]);
    // A change brought back from Excel waits on the second twin: it stays, and says why.
    db.insert(proposed_changes).values({ rfp_id, source: "excel", batch_id: "b", target_type: "response_item", target_id: titleAgain.requirement_id, base_version: 0, base_text: "", current_version: 0, proposed_text: "VP", created_by: "joana" }).run();
    const r = removeAnswerCellTwins(db, rfp_id, "connor");
    expect(r.removed.map((t) => t.twin.label)).toEqual(["#62"]);
    expect(r.stayed.map((t) => [t.twin.label, t.stays])).toEqual([["#63", "A change brought back from a file waits on it."]]);
    const status = (id: string) => db.select({ s: requirements.status }).from(requirements).where(eq(requirements.requirement_id, id)).get()!.s;
    expect(status(contactAgain.requirement_id)).toBe(REMOVED_STATUS);
    expect([status(contact.requirement_id), status(title.requirement_id), status(titleAgain.requirement_id)]).not.toContain(REMOVED_STATUS);
    // Running it again finds only the one that stays.
    expect(answerCellTwins(db, rfp_id).map((t) => t.twin.label)).toEqual(["#63"]);
  });
});
