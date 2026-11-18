import { describe, expect, it } from "vitest";
import { certificationsFact, CERTIFICATIONS_LABEL } from "./certifications-fact";
import type { FactRow } from "./numbers";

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
