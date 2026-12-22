import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import { requirements, rfp_opportunities } from "@/lib/domain/schema";
import { labelFixer, restoreByFile } from "./source-label";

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

describe("restoreByFile on a long list", () => {
  it("restores 40,000 labels of one file in well under a second", () => {
    const rows = Array.from({ length: 40_000 }, (_, i) => ({ label: `${Math.floor(i / 9) + 1}.0${(i % 9) + 1}`, file: "f" }));
    rows.push({ label: "7.1", file: "f" });
    const start = performance.now();
    const out = restoreByFile(rows);
    expect(performance.now() - start).toBeLessThan(1000);
    expect(out.get("7.1")).toBe("7.10");
  });
});
