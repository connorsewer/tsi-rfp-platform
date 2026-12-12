import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { previewFactWording } from "@/lib/library/fact-wording";
import type { FactRow } from "@/lib/facts/resolve";
import { certificationCheck } from "./certifications";
import { certificationsFact, CERTIFICATIONS_LABEL, readCertificationSet } from "./certifications-fact";
import { DEFAULT_CERTIFICATIONS } from "@/lib/governance/certifications";

/** The shipped Facts set: HITRUST not held, ISO 27001 aligned. */
const D = DEFAULT_CERTIFICATIONS;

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
  it("with no certifications fact, the check falls back to its own default list, as before", () => {
    const db = openDb(":memory:");
    const text = "TSI is HITRUST certified and holds PCI DSS 3.2.";
    expect(certificationCheck(text, readCertificationSet(db))).toEqual(certificationCheck(text, D));
  });

  it("fix wording reads the overlay's row over the KB's, as the check does", () => {
    const db = openDb(":memory:");
    // The KB row does not name PCI DSS, so "PCI DDS" would stay; the overlay names it, wins, and the spelling is fixed.
    db.insert(S.facts_registry).values({ fact_id: "kb-certs", label: CERTIFICATIONS_LABEL, value_text: "SOC 2 Type II", source: "registry", governance: "verified" }).run();
    db.insert(S.facts_registry).values({ fact_id: "demo-d3-certifications", label: CERTIFICATIONS_LABEL, value_text: "SOC 2 Type II, PCI DSS 4.0", source: "demo_overlay", governance: "approved" }).run();
    db.insert(S.fact_stewardship).values({ fact_id: "demo-d3-certifications", confirmed_at: "2026-11-04T12:00:00Z", confirmed_by: "writer.one" }).run();
    db.insert(S.content_items).values({ title: "iso", content_type: "atomic_answer", content_text_or_reference: "TSI is PCI DDS compliant.", content_hash: "h-pci", origin: "responsive_export" }).run();
    expect(previewFactWording(db).groups[0].items[0].changes[0].rule).toBe("pci_dss");
    db.delete(S.facts_registry).where(eq(S.facts_registry.fact_id, "demo-d3-certifications")).run();
    db.insert(S.fact_stewardship).values({ fact_id: "kb-certs", confirmed_at: "2026-11-04T12:00:00Z", confirmed_by: "writer.one" }).run();
    expect(previewFactWording(db).answers).toBe(0);
  });

  it("reads a company's own certifications for that company's subject, and TSI's for everyone else (D-547)", async () => {
    const { openDb } = await import("@/lib/domain/db");
    const S = await import("@/lib/domain/schema");
    const { readCertificationSet } = await import("./certifications-fact");
    const db = openDb(":memory:");
    db.insert(S.facts_registry).values({ fact_id: "kb-certs", label: CERTIFICATIONS_LABEL, value_text: "SOC 2 Type II", source: "registry", governance: "verified" }).run();
    db.insert(S.fact_values).values({ fact_id: "kb-certs", scope: "entity", scope_id: "TSI_CANADA", value_text: "SOC 2 Type II, PCI DSS 4.0", set_by: "test" }).run();
    const canada = readCertificationSet(db, { rfp_id: null, company: "TSI_CANADA", line: null });
    const tsi = readCertificationSet(db);
    expect(canada.positions.get("pci_dss")?.status).toBe("held");
    expect(tsi.positions.get("pci_dss")?.status).not.toBe("held");
    expect(readCertificationSet(db, { rfp_id: null, company: "DEBTNEXT", line: null })).toEqual(tsi);
  });
});
