import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { factUsage, proofOf } from "./registry";

describe("proofOf", () => {
  it("names the registry's proof statuses in the page's words", () => {
    expect(proofOf({ governance: "verified", pending_sign_off: false }).label).toBe("Verified");
    expect(proofOf({ governance: "external-safe", pending_sign_off: false }).label).toBe("External-safe");
    expect(proofOf({ governance: "needs-verification", pending_sign_off: false })).toMatchObject({ kind: "needs_verification", label: "Needs verification" });
  });

  it("reads the approver out of an overlay's pending text", () => {
    expect(proofOf({ governance: "pending Budish sign-off", pending_sign_off: true })).toEqual({ kind: "pending", label: "Pending approval: Budish", approver: "Budish" });
    expect(proofOf({ governance: "pending_approval", pending_sign_off: true }).label).toBe("Pending approval");
  });
});

describe("factUsage", () => {
  it("counts only the current answer's number checks, keeping the worst verdict per fact", () => {
    const db = openDb(":memory:");
    const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "R", issuer_name: "I" }).returning().get();
    const req = db.insert(S.requirements).values({ rfp_id: rfp.rfp_id, requirement_text: "q", normalized_requirement: "q", category: "c", source_label: "4.01" }).returning().get();
    const flag = (fact_id: string, verdict: "green" | "red") => ({ kind: "number_check" as const, verdict, claim_text: "x", detail: "d", fact_id });
    db.insert(S.response_items).values({ rfp_id: rfp.rfp_id, requirement_id: req.requirement_id, version: 1, response_text: "v1", governance_flags: [flag("old", "green")] }).run();
    db.insert(S.response_items)
      .values({ rfp_id: rfp.rfp_id, requirement_id: req.requirement_id, version: 2, response_text: "v2", governance_flags: [flag("hc", "green"), flag("hc", "red"), { kind: "trust_status", verdict: "amber", claim_text: "y", detail: "d" }] })
      .run();

    const used = factUsage(db, rfp.rfp_id);
    expect(used.has("old")).toBe(false);
    expect(used.get("hc")).toEqual([{ requirement_id: req.requirement_id, label: "4.01", verdict: "red" }]);
    expect(used.size).toBe(1);
  });
});
