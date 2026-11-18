import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import { rfp_opportunities } from "@/lib/domain/schema";
import { runAction } from "@/lib/actions/define";
import type { Principal } from "@/lib/actions/principal";
import { SUBMISSION_ACTIONS } from "./submission-actions";

// D-181: authorizing and recording a submission are on the line. Defined like any act, with no tool for Ask.

const NIKKI: Principal = { person_id: "p-nikki", actor_id: "nikki.parker", role: "super_admin", via: "button", correlation_id: "c-1" };

function rfp(lifecycle_state: "final_qa" | "withdrawn_closed") {
  const db = openDb(":memory:");
  return { db, rfp_id: db.insert(rfp_opportunities).values({ rfp_name: "Submission", issuer_name: "Issuer", lifecycle_state }).returning().get().rfp_id };
}

const authorize = (rfp_id: string, over: Record<string, unknown> = {}) => ({ rfp_id, submission_method: "portal", rationale: "QA signed off.", conditions: [], package_version: "", ...over });
const receipt = (rfp_id: string) => ({ rfp_id, submission_method: "portal", confirmation_type: "portal_screen", confirmation_identifier: "", evidence_references: [] });

describe("submission definitions", () => {
  it("put authorizing and the receipt on the line", () => {
    expect([SUBMISSION_ACTIONS.submission_authorize.class, SUBMISSION_ACTIONS.submission_record_receipt.class]).toEqual(["line", "line"]);
  });

  it("refuse a closed RFP", async () => {
    const { db, rfp_id } = rfp("withdrawn_closed");
    expect(await runAction(SUBMISSION_ACTIONS.submission_authorize, NIKKI, authorize(rfp_id), { db })).toMatchObject({ ok: false, code: "rfp_closed" });
    expect(await runAction(SUBMISSION_ACTIONS.submission_record_receipt, NIKKI, receipt(rfp_id), { db })).toMatchObject({ ok: false, code: "rfp_closed" });
  });

  it("keep the form's words for what's missing", async () => {
    const { db, rfp_id } = rfp("final_qa");
    expect(await runAction(SUBMISSION_ACTIONS.submission_authorize, NIKKI, authorize(rfp_id, { submission_method: "" }), { db })).toMatchObject({ message: "Pick how this is being submitted." });
    // D-545: the reason is the person's to give or leave out.
    expect(await runAction(SUBMISSION_ACTIONS.submission_authorize, NIKKI, authorize(rfp_id, { rationale: " " }), { db })).toMatchObject({ ok: true });
    expect(await runAction(SUBMISSION_ACTIONS.submission_record_receipt, NIKKI, { ...receipt(rfp_id), confirmation_type: "" }, { db })).toMatchObject({ message: "Choose what kind of confirmation you have." });
  });
});
