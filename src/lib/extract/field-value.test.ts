import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import { extracted_fields, rfp_opportunities, source_references } from "@/lib/domain/schema";
import { foundField } from "@/lib/decide/kickoff";
import { rfpBrief } from "@/lib/rfp/brief";
import { rfpFrame } from "@/lib/rfp/frame";
import { portfolioRows } from "@/lib/rfp/portfolio";
import { rfpOverview } from "@/lib/rfp/overview";
import { byField, fieldRow, settledField, valueOf, wordsOf } from "./field-value";

/**
 * D-485. One RFP, three fields: a term the read found, a submission method it found twice and could not
 * choose between, and a scope it was not sure of. On main b15bea55 the Overview showed the unsure scope
 * as the buyer's words while its Term and Submit by, Start's facts and the kick-off hid every unsettled
 * field. Every summary now shows the settled field and none of the others.
 */

function seed() {
  const db: Db = openDb(":memory:");
  const rfp_id = db.insert(rfp_opportunities).values({ rfp_name: "Fields", issuer_name: "Buyer", lifecycle_state: "drafting" }).returning().get().rfp_id;
  const ref = db
    .insert(source_references)
    .values({ source_object_type: "package_item", source_object_id: "pi-1", locator_type: "page", locator_value: "4", captured_by: "test" })
    .returning()
    .get().source_reference_id;
  const field = (field_name: string, status: (typeof extracted_fields.$inferInsert)["status"], v: Partial<typeof extracted_fields.$inferInsert>) =>
    db.insert(extracted_fields).values({ rfp_id, field_name, status, confidence: 0.9, source_reference_ids: [ref], ...v }).run();
  field("contract_term", "found", { extracted_value: "three (3) years", normalized_value: "3 years" });
  field("submission_method", "conflicting", { extracted_value: "Portal; also by mail", normalized_value: "portal" });
  field("service_scope", "ambiguous", { extracted_value: "Interpretation services for the county." });
  return { db, rfp_id };
}

describe("D-485: a field's value is read once", () => {
  it("every summary shows the settled field and none of the unsettled ones", () => {
    const { db, rfp_id } = seed();
    const start = rfpBrief(db, rfp_id, []).fields.map((f) => [f.label, f.value]);
    const overview = rfpOverview(db, rfp_id)!.brief;
    const facts = overview.facts.map((f) => [f.label, f.value]);

    expect(start).toContainEqual(["Contract term", "3 years"]);
    expect(facts).toContainEqual(["Term", "3 years"]);
    expect(foundField(db, rfp_id, "contract_term")).toBe("3 years");

    expect(start.some(([label]) => label === "Submission method")).toBe(false);
    expect(facts.some(([label]) => label === "Submit by")).toBe(false);
    expect(foundField(db, rfp_id, "submission_method")).toBeNull();
    expect(overview.scope).toBeNull();
    expect(settledField(db, rfp_id, "service_scope")).toBeNull();
  });

  it("the value is the person's, else the tidied one, else the read words; the buyer's words put the read words before the tidied", () => {
    const parts = { human_value: null, normalized_value: "3 years", extracted_value: "three (3) years" };
    expect(valueOf(parts)).toBe("3 years");
    expect(wordsOf(parts)).toBe("three (3) years");
    expect(valueOf({ ...parts, human_value: "36 months" })).toBe("36 months");
    expect(wordsOf({ ...parts, human_value: "36 months" })).toBe("36 months");
    expect(valueOf(null)).toBeNull();
  });

  it("with more than one row for a field, the confirmed one wins, else the newest", () => {
    const { db, rfp_id } = seed();
    db.insert(extracted_fields).values({ rfp_id, field_name: "contract_term", status: "human_confirmed", human_value: "36 months", confidence: 1, created_at: "2020-01-01T00:00:00.000Z" }).run();
    db.insert(extracted_fields).values({ rfp_id, field_name: "contract_term", status: "found", normalized_value: "5 years", confidence: 1, created_at: "2030-01-01T00:00:00.000Z" }).run();
    expect(valueOf(fieldRow(db, rfp_id, "contract_term"))).toBe("36 months");
    const rows = db.select().from(extracted_fields).all();
    expect(valueOf(byField(rows).get("contract_term"))).toBe("36 months");
  });

  it("with two deadline rows, the RFP list reads the same row as the header", () => {
    const { db, rfp_id } = seed();
    db.insert(extracted_fields).values({ rfp_id, field_name: "submission_deadline", status: "human_confirmed", human_value: "2026-12-01 2:00 PM CST", confidence: 1, created_at: "2020-01-01T00:00:00.000Z" }).run();
    db.insert(extracted_fields).values({ rfp_id, field_name: "submission_deadline", status: "found", normalized_value: "2026-12-01T14:00:00-08:00", confidence: 1, created_at: "2030-01-01T00:00:00.000Z" }).run();
    const header = rfpFrame(db, rfp_id)!.deadlineSource;
    expect(header).toBe("2026-12-01 2:00 PM CST");
    expect(portfolioRows(db).find((r) => r.rfp_id === rfp_id)?.deadline_source).toBe(header);
  });

  it("no other file spells the value order or the settled rule", () => {
    const ROOT = join(__dirname, "..", "..");
    const HOME = "lib/extract/field-value.ts";
    const ALLOWED = new Set([
      // The award date keeps the read's own form when it is a date, so Plan says what Fields says (D-382).
      "lib/rfp/key-dates.ts",
      // Extraction itself: what a read found before any person saw it, the version digest of a row, and the read-back of a claim.
      "lib/extract/metadata.ts",
      "lib/extract/field-actions.ts",
      "lib/extract/field-check.ts",
      "lib/extract/selfcheck.ts",
      // Scans every word a row holds for a broken letter; not a value.
      "lib/text/ligature-fix.ts",
    ]);
    const SPELLED = [/human_value\s*\?\?/, /normalized_value\s*\?\?[^\n]*extracted_value/, /extracted_value\s*\?\?[^\n]*normalized_value/, /\.human\s*\?\?/, /coalesce\(\s*human_value/, /=== "found"[^\n]{0,60}=== "human_confirmed"/, /!== "found" && [^\n]{0,30}!== "human_confirmed"/, /new Set\(\[[^\]]*"found"[^\]]*"human_confirmed"/];
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) walk(path);
        else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) files.push(path);
      }
    };
    walk(ROOT);
    const found = files.flatMap((path) => {
      const rel = relative(ROOT, path);
      if (rel === HOME || ALLOWED.has(rel)) return [];
      return readFileSync(path, "utf8")
        .split("\n")
        .flatMap((line, i) => (SPELLED.some((re) => re.test(line)) ? [`${rel}:${i + 1}`] : []));
    });
    expect(found).toEqual([]);
  });
});
