import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { factUsage, proofOf, withCurrentProof } from "./registry";
import { plainDetail } from "@/lib/tsi/governance-map";
import { expertDetail } from "./expert-text";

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

describe("withCurrentProof", () => {
  const stored = '"4,900 employees" is not what the registry says for Company headcount: registry says 10,000+ (D1 overlay, pending sign-off). It supersedes the registry row, which says 4,900.';
  const flag = { kind: "number_check", verdict: "red", claim_text: "4,900 employees", detail: stored };
  const seed = (governance: string) => {
    const db = openDb(":memory:");
    db.insert(S.facts_registry)
      .values([
        { fact_id: "hc", label: "Company headcount", value_text: "4,900", source: "registry", governance: "verified" },
        { fact_id: "demo-d1-hc", label: "Company headcount", value_text: "10,000+", value_number: 10000, source: "demo_overlay", governance },
      ])
      .run();
    return db;
  };

  it("drops a sign-off the fact has had since the check, so From RFPs and the expert page say what Facts says", () => {
    const [f] = withCurrentProof(seed("verified"))([flag]);
    expect(f.detail).toBe('"4,900 employees" is not what the registry says for Company headcount: registry says 10,000+. It supersedes the registry row, which says 4,900.');
    expect(plainDetail(f.detail)).not.toMatch(/sign-off/);
    expect(expertDetail(f.detail)).toBe("\"4,900 employees\" is not what TSI's records say for Company headcount: TSI's records say 10,000+.");
  });

  it("says pending sign-off while Facts does, on the expert page too", () => {
    const [f] = withCurrentProof(seed("pending Budish sign-off"))([flag]);
    expect(plainDetail(f.detail)).toContain("10,000+ (pending sign-off).");
    expect(expertDetail(f.detail)).toContain("TSI's records say 10,000+ (pending sign-off).");
  });

  it("leaves other checks and facts it can't find as they are", () => {
    const db = seed("verified");
    const other = { kind: "citation_check", verdict: "red", claim_text: "x", detail: stored };
    const unknown = { ...flag, detail: stored.replace("Company headcount", "Fleet size") };
    expect(withCurrentProof(db)([other, unknown])).toEqual([other, unknown]);
  });
});
