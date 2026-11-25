import { describe, expect, it } from "vitest";
import { certificationsFact, CERTIFICATIONS_LABEL } from "./certifications-fact";
import type { FactRow } from "@/lib/facts/resolve";

const row = (fact_id: string, source: string, value_text: string, label = CERTIFICATIONS_LABEL): FactRow =>
  ({ fact_id, label, value_text, value_number: null, unit: null, source, governance: "approved", as_of: null, note: null }) as FactRow;

describe("certificationsFact (D-553 step 1: one reader)", () => {
  it("takes the overlay's row over the registry's, in either order", () => {
    const kb = row("kb-certs", "registry", "SOC 2 Type II, HITRUST, ISO 27001");
    const overlay = row("demo-d3-certifications", "demo_overlay", "SOC 2 Type II; ISO 27001 aligned (not certified)");
    expect(certificationsFact([kb, overlay])?.fact_id).toBe("demo-d3-certifications");
    expect(certificationsFact([overlay, kb])?.fact_id).toBe("demo-d3-certifications");
  });

  it("falls back to the registry row, and finds nothing when there is no certifications fact", () => {
    expect(certificationsFact([row("kb-certs", "registry", "SOC 2 Type II")])?.fact_id).toBe("kb-certs");
    expect(certificationsFact([row("x", "registry", "10,000+", "Company headcount")])).toBeUndefined();
  });
});

describe("the one reader, read from a database", () => {
  it("with no certifications fact, the check falls back to its own default list, as before", async () => {
    const { openDb } = await import("@/lib/domain/db");
    const { certificationCheck } = await import("./certifications");
    const { certificationsText } = await import("./certifications-fact");
    const { REGISTRY_SUBJECT } = await import("@/lib/facts/resolve");
    const db = openDb(":memory:");
    expect(certificationsText(db, REGISTRY_SUBJECT)).toBeUndefined();
    const text = "TSI is HITRUST certified and holds PCI DSS 3.2.";
    expect(certificationCheck(text, certificationsText(db, REGISTRY_SUBJECT))).toEqual(certificationCheck(text));
  });

  it("fix wording reads the overlay's row over the KB's, as the check does", async () => {
    const { openDb } = await import("@/lib/domain/db");
    const S = await import("@/lib/domain/schema");
    const { previewFactWording } = await import("@/lib/library/fact-wording");
    const db = openDb(":memory:");
    // The KB row does not name ISO 27001, so it would take the claim out; the overlay names it, and wins.
    db.insert(S.facts_registry).values({ fact_id: "kb-certs", label: CERTIFICATIONS_LABEL, value_text: "SOC 2 Type II", source: "registry", governance: "verified" }).run();
    db.insert(S.facts_registry).values({ fact_id: "demo-d3-certifications", label: CERTIFICATIONS_LABEL, value_text: "SOC 2 Type II, ISO 27001", source: "demo_overlay", governance: "approved" }).run();
    db.insert(S.fact_stewardship).values({ fact_id: "demo-d3-certifications", confirmed_at: "2026-11-04T12:00:00Z", confirmed_by: "nikki.parker" }).run();
    db.insert(S.content_items).values({ title: "iso", content_type: "atomic_answer", content_text_or_reference: "TSI is ISO 27001 certified. We protect data.", content_hash: "h-iso", origin: "responsive_export" }).run();
    expect(previewFactWording(db).answers).toBe(0);
    db.delete(S.facts_registry).where((await import("drizzle-orm")).eq(S.facts_registry.fact_id, "demo-d3-certifications")).run();
    db.insert(S.fact_stewardship).values({ fact_id: "kb-certs", confirmed_at: "2026-11-04T12:00:00Z", confirmed_by: "nikki.parker" }).run();
    expect(previewFactWording(db).groups[0].items[0].changes[0].rule).toBe("iso_hitrust_removed");
  });
});
