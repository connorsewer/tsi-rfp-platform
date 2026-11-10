import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { decideProposed, propose } from "@/lib/changes/proposed";
import { editResponse } from "@/lib/review/states";
import { batchRows } from "./changes-view";

function seed() {
  const db = openDb(":memory:");
  const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "SGI RFP", issuer_name: "SGI", line_of_business: "TSI_CANADA" }).returning().get();
  const q = db.insert(S.requirements).values({ rfp_id: rfp.rfp_id, ordinal: 0, requirement_text: "Describe security.", normalized_requirement: "security", category: "security", source_label: "4.01" }).returning().get();
  const v1 = db.insert(S.response_items).values({ rfp_id: rfp.rfp_id, requirement_id: q.requirement_id, version: 1, response_text: "We use RBAC." }).returning().get();
  const words = { target_type: "response_item" as const, target_id: q.requirement_id, base_version: 1, base_text: "We use RBAC.", current_version: 1 };
  return { db, rfp_id: rfp.rfp_id, v1, words };
}

describe("changeRows", () => {
  it("marks the rows Accept all must leave: an answer that moved on, and a proposal that adds a blocked claim (D-086)", () => {
    const { db, rfp_id, v1, words } = seed();
    const batch_id = propose(db, {
      rfp_id,
      source: "notes",
      actor_id: "nikki.parker",
      proposals: [
        { ...words, proposed_text: "We use role-based access control." },
        { ...words, proposed_text: "We use RBAC and hold HITRUST certification." },
      ],
    });
    // Rows in one batch share a time, so read them by what they propose.
    const rows = batchRows(db, batch_id).sort((a, b) => a.editable.localeCompare(b.editable));
    expect(rows.map((r) => [r.current_text, r.blocked])).toEqual([
      [null, ["HITRUST certification"]],
      [null, []],
    ]);

    // An answer saved meanwhile moves every pending row on; a decided row flags nothing.
    expect(editResponse(db, { response_item_id: v1.response_item_id, response_text: "We use RBAC, reviewed quarterly.", actor_id: "nikki.parker" }).ok).toBe(true);
    expect(decideProposed(db, { change_id: rows[0].change_id, decision: "rejected", actor_id: "nikki.parker" })).toMatchObject({ ok: true });
    const after = batchRows(db, batch_id).sort((a, b) => a.editable.localeCompare(b.editable));
    expect(after[0]).toMatchObject({ decision: "rejected", current_text: null, blocked: [] });
    expect(after[1]).toMatchObject({ decision: "pending", current_version: 2, current_text: "We use RBAC, reviewed quarterly.", blocked: [], redo: true });
    expect(after[0].redo).toBe(false);
  });

  it("redoes only an AI rewrite that moved on, never a Word copy's change (D-422)", () => {
    const { db, rfp_id, v1, words } = seed();
    const word = propose(db, { rfp_id, source: "word", actor_id: "nikki.parker", proposals: [{ ...words, proposed_text: "We use RBAC daily." }] });
    const chat = propose(db, { rfp_id, source: "chat", actor_id: "nikki.parker", proposals: [{ ...words, proposed_text: "We use role-based access." }] });
    expect(batchRows(db, chat)[0].redo).toBe(false);
    editResponse(db, { response_item_id: v1.response_item_id, response_text: "# **Access**\n\nWe use RBAC.", actor_id: "nikki.parker" });
    expect(batchRows(db, chat)[0]).toMatchObject({ redo: true, no_redo: null });
    expect(batchRows(db, word)[0].redo).toBe(false);
  });

  it("names the RFP, and says when an Ask conversation that read outside text proposed it (WO-ask step 2)", () => {
    const { db, rfp_id, words } = seed();
    const provenance = { retrieval_snapshot_id: null, source_content_item_ids: [], sources: [], claims: [], unsupported_inferences: [] };
    const batch_id = propose(db, {
      rfp_id,
      source: "chat",
      actor_id: "joanna.neal",
      batch_id: "turn-9",
      proposals: [
        { ...words, proposed_text: "We use role-based access control.", provenance },
        { ...words, proposed_text: "We use RBAC, reviewed quarterly.", provenance: { ...provenance, marked: true as const } },
      ],
    });
    const rows = batchRows(db, batch_id).sort((a, b) => a.editable.localeCompare(b.editable));
    expect(rows.map((r) => [r.rfp_id, r.source, r.marked])).toEqual([
      [rfp_id, "chat", true],
      [rfp_id, "chat", false],
    ]);
  });
});
