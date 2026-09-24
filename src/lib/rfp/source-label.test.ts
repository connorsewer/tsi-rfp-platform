import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import { requirements, rfp_opportunities } from "@/lib/domain/schema";
import { labelFixer } from "./source-label";

describe("labelFixer (Write test pass: SGI 1.10 read as 1.1)", () => {
  it("restores the zero for every reader of one RFP, and leaves other RFPs alone", () => {
    const db = openDb(":memory:");
    const add = (name: string, labels: string[]) => {
      const rfp = db.insert(rfp_opportunities).values({ rfp_name: name, issuer_name: "Issuer" }).returning().get();
      labels.forEach((source_label, ordinal) => db.insert(requirements).values({ rfp_id: rfp.rfp_id, ordinal, requirement_text: `Q ${source_label}`, normalized_requirement: `q ${source_label}`, category: "experience", kind: "question", source_label }).run());
      return rfp.rfp_id;
    };
    const sgi = add("SGI", ["1.09", "1.1", "1.11"]);
    const other = add("Other", ["1.1", "1.2"]);
    expect(labelFixer(db, sgi)("1.1")).toBe("1.10");
    expect(labelFixer(db, sgi)(null)).toBeNull();
    expect(labelFixer(db, other)("1.1")).toBe("1.1");
  });
});
