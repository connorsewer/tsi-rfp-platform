import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { extractionRefusal } from "./run";

describe("extractionRefusal", () => {
  it("lets extraction run from package ready and during analysis, and says why not otherwise", () => {
    const db = openDb(":memory:");
    const at = (lifecycle_state: (typeof S.rfp_opportunities.$inferInsert)["lifecycle_state"]) =>
      extractionRefusal(db, db.insert(S.rfp_opportunities).values({ rfp_name: "R", issuer_name: "I", lifecycle_state }).returning().get().rfp_id);
    expect(at("package_ready")).toBeNull();
    expect(at("analysis_in_progress")).toBeNull();
    expect(at("package_acquisition")).toMatch(/attested/);
    expect(at("drafting")).toMatch(/already ran/);
    expect(at("lost_closed")).toMatch(/closed/);
    expect(extractionRefusal(db, "nope")).toBe("No such RFP.");
  });
});
