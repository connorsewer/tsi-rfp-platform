import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { latestResponses, latestStatuses } from "./latest-version";

function seed() {
  const db = openDb(":memory:");
  const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "Test RFP", issuer_name: "Test buyer", lifecycle_state: "drafting" }).returning().get();
  const row = (ordinal: number, label: string) =>
    db
      .insert(S.requirements)
      .values({ rfp_id: rfp.rfp_id, ordinal, source_label: label, kind: "question", status: "unreviewed", category: "general", requirement_text: `Question ${ordinal}`, normalized_requirement: `q${ordinal}` })
      .returning()
      .get().requirement_id;
  const ids = [row(0, "1.01"), row(1, "1.1")];
  return { db, rfp_id: rfp.rfp_id, ids };
}

describe("latestResponses: each question's newest version only", () => {
  it("reads the newest version, and with approvedOnly drops a question whose newest version is not approved", () => {
    const { db, rfp_id, ids } = seed();
    const answer = (requirement_id: string, version: number, status: "approved" | "drafted", text: string) =>
      db.insert(S.response_items).values({ rfp_id, requirement_id, version, status, response_text: text }).run();
    // Saved out of order, so the newest version is never simply the last row read.
    answer(ids[0], 1, "approved", "First.");
    answer(ids[0], 3, "drafted", "Third.");
    answer(ids[0], 2, "drafted", "Second.");
    answer(ids[1], 2, "approved", "Approved.");
    answer(ids[1], 1, "drafted", "Only draft.");
    const latest = latestResponses(db, rfp_id);
    expect([...latest].map(([id, a]) => [id, a.version, a.response_text])).toEqual([
      [ids[0], 3, "Third."],
      [ids[1], 2, "Approved."],
    ]);
    expect([...latestResponses(db, rfp_id, { approvedOnly: true }).keys()]).toEqual([ids[1]]);
    expect([...latestStatuses(db, rfp_id)].map(([id, s]) => [id, s.version, s.status])).toEqual([
      [ids[0], 3, "drafted"],
      [ids[1], 2, "approved"],
    ]);
  });
});
