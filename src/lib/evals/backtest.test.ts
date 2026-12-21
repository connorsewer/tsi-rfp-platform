import { inArray } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { seedUiFixture } from "@/lib/evals/ui-fixture";
import { contentHash } from "@/lib/retrieve/import";
import { leakedSources, reasonFor, removeLeaks, tagPiece, type SentPiece } from "./backtest";

const SENT =
  "Our collection program pairs a dedicated account manager with weekly performance reviews, documented escalation paths for disputes, secure file transfer for placements and returns, and a monthly report on recovery rates by placement month.";

const piece: SentPiece = { kind: "question", question: "Describe how you manage accounts placed with you and report on results.", answer: SENT, bid_key: "Healthcare 1/Test Buyer", buyer: "Test Buyer", shipped_on: "2026-08-20" };

function db() {
  const d = openDb(":memory:");
  seedUiFixture(d);
  const add = (id: string, origin: string, metadata: Record<string, unknown>, created_at: string) =>
    d.insert(S.content_items)
      .values({ content_item_id: id, title: id, content_type: "atomic_answer", content_text_or_reference: SENT, content_hash: contentHash(id, SENT), line_of_business_tags: ["OTHER"], origin: origin as "responsive_export", metadata, created_at })
      .run();
  // The bid's own sent answer, kept as a sent-proposal entry after it went out (D-380 makes these).
  add("own-bid-entry", "shipped_proposal", {}, "2026-09-02T12:00:00Z");
  // The same words, written in Responsive long before: reusing them is what the Library is for.
  add("older-entry", "responsive_export", { responsive_updated: "2026-03-01" }, "2026-09-23T00:00:00Z");
  d.insert(S.shipped_answers)
    .values({ shipped_answer_id: "s1", bid_key: piece.bid_key, buyer: piece.buyer, shipped_on: piece.shipped_on, kind: "question", question: piece.question, answer_text: SENT, piece_hash: "h", source_file: "f.docx", ordinal: 1, content_item_id: "older-entry", match: "same", match_score: 1 })
    .run();
  return d;
}

describe("D-512: a bid never drafts from its own sent answer", () => {
  it("retires for that bid an entry written after the bid went out that repeats its answer, and keeps the older one", () => {
    const d = db();
    const retired = removeLeaks(d, [piece]);
    expect([...(retired.get(piece.bid_key) ?? [])]).toEqual(["own-bid-entry"]);
    expect(d.select().from(S.shipped_answers).where(inArray(S.shipped_answers.bid_key, [piece.bid_key])).all()).toHaveLength(0);
  });

  it("flags a cited source that repeats the sent answer and was written after it, and not the older one", () => {
    const d = db();
    expect(leakedSources(d, ["own-bid-entry", "older-entry"], piece)).toEqual(["own-bid-entry"]);
  });
});

describe("D-512: which questions are scored, and why a draft missed", () => {
  it("leaves out labels, whole sections and summaries", () => {
    expect(tagPiece({ ...piece, question: "Company name" })).toBe("short_label");
    expect(tagPiece({ ...piece, answer: "x".repeat(16_000) })).toBe("whole_section");
    expect(tagPiece({ ...piece, question: "Provide an executive summary of your proposal and approach." })).toBe("summary");
    expect(tagPiece({ ...piece, question: "FACS maintains a complete, date- and time-stamped history of all account activity:" })).toBe("answer_fragment");
    expect(tagPiece(piece)).toBe("kept");
  });

  it("calls a miss a wrong source when the Library held most of the sent answer and the draft did not cite it", () => {
    const miss = { result: "rewrite" as const, reason: "missing" as const, missing: "" };
    expect(reasonFor(miss, { share: 0.7, cited: false })).toBe("wrong_source");
    expect(reasonFor(miss, { share: 0.7, cited: true })).toBe("gap");
    expect(reasonFor(miss, { share: 0.1, cited: false })).toBe("gap");
    expect(reasonFor({ ...miss, reason: "bid_specific" }, { share: 0.9, cited: false })).toBe("bid_specific");
    expect(reasonFor({ result: "usable", reason: "none", missing: "" }, { share: 0, cited: false })).toBe("none");
  });
});
