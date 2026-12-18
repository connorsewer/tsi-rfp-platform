import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { recordEvent } from "@/lib/domain/events";
import { insertReceipt } from "@/lib/export/receipts";
import { sentVersions } from "./sent-answers";

// D-630: which answer versions a bid sent, best first: the newest live receipt, the exports, then approved.
function setup() {
  const db = openDb(":memory:");
  db.insert(S.people).values({ person_id: "ana.ruiz", name: "Ana Ruiz" }).run();
  const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "Collections", issuer_name: "City of Springfield", lifecycle_state: "awaiting_outcome" }).returning().get();
  const q = db.insert(S.requirements).values({ rfp_id: rfp.rfp_id, requirement_text: "Q", normalized_requirement: "q", category: "general" }).returning().get();
  const version = (n: number) => db.insert(S.response_items).values({ rfp_id: rfp.rfp_id, requirement_id: q.requirement_id, version: n, response_text: `v${n}`, status: "approved" }).returning().get().response_item_id;
  const receipt = (at: string, ids: string[]) =>
    insertReceipt(db, { rfp_id: rfp.rfp_id, submitted_at: at, submission_method: "portal", submitted_by: "ana.ruiz", confirmation_type: "portal_email", shipped_response_item_ids: ids, delivery_status: "submitted" });
  const exported = (ids: string[]) => recordEvent(db, { rfp_id: rfp.rfp_id, event_type: "export.docx_created", actor_id: "ana.ruiz", correlation_id: "x", metadata: { path: "f", response_item_ids: ids } });
  return { db, rfp_id: rfp.rfp_id, version, receipt, exported };
}

describe("what a bid sent (D-630)", () => {
  it("reads only the newest receipt: one that names no versions sends the read on to the exports, not to an older receipt", () => {
    const { db, rfp_id, version, receipt, exported } = setup();
    const [v1, v2, v3] = [version(1), version(2), version(3)];
    receipt("2026-07-01T00:00:00.000Z", [v1]);
    exported([v2]);
    receipt("2026-07-20T00:00:00.000Z", []);
    expect(sentVersions(db, [rfp_id]).get(rfp_id)).toEqual({ ids: new Set([v2]), from: "export" });
    receipt("2026-07-21T00:00:00.000Z", [v3]);
    expect(sentVersions(db, [rfp_id]).get(rfp_id)).toEqual({ ids: new Set([v3]), from: "receipt" });
  });

  it("falls back to the current approved version when nothing recorded the send", () => {
    const { db, rfp_id, version } = setup();
    version(1);
    const v2 = version(2);
    expect(sentVersions(db, [rfp_id, "none"])).toEqual(
      new Map([
        [rfp_id, { ids: new Set([v2]), from: "approved" }],
        ["none", { ids: new Set(), from: "approved" }],
      ]),
    );
  });
});
