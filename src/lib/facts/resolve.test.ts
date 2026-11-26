import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { CERTIFICATIONS_LABEL, certificationsFact } from "@/lib/governance/certifications-fact";
import { factsFor, LOB_VALUE, REGISTRY_SUBJECT, RFP_VALUE, subjectOfRfp, type FactRow } from "./resolve";

const row = (fact_id: string, label: string, value_text: string, source = "registry", value_number: number | null = null): FactRow => ({
  fact_id,
  label,
  value_text,
  value_number,
  unit: null,
  source,
  governance: "",
  as_of: null,
  note: null,
});

function setup() {
  const db = openDb(":memory:");
  db.insert(S.facts_registry)
    .values([
      row("sites", "Number of sites", "20+", "registry", 20),
      row("certs", "Certifications", "SOC 2 Type II"),
      row("certs-d1", "Certifications", "SOC 2 Type II, PCI DSS 4.0", "demo_overlay"),
    ])
    .run();
  const rfp = (lob: "ARM" | "HCRCM", name: string) => db.insert(S.rfp_opportunities).values({ rfp_name: name, issuer_name: name, line_of_business: lob }).returning().get();
  const value = (scope: "rfp" | "line_of_business", scope_id: string, value_text: string, value_number: number) =>
    db.insert(S.fact_values).values({ fact_id: "sites", scope, scope_id, value_text, value_number, set_by: "test" }).run();
  const sites = (rfp_id: string | null) => factsFor(db, subjectOfRfp(rfp_id)).find((c) => c.label === "Number of sites")!;
  return { db, rfp, value, sites };
}

describe("D-547 the fact resolver", () => {
  it("reads the registry for the registry subject, with the overlay row winning", () => {
    const { db } = setup();
    const facts = factsFor(db, REGISTRY_SUBJECT);
    expect(facts.map((c) => c.label)).toEqual(["Number of sites", "Certifications"]);
    expect(factsFor(db, REGISTRY_SUBJECT).find((c) => c.label === CERTIFICATIONS_LABEL)?.fact).toMatchObject({ fact_id: "certs-d1" });
    expect(facts.find((c) => c.label === "Certifications")!.superseded).toMatchObject({ fact_id: "certs" });
  });

  it("reads an RFP's own value first, then its line of business's, then the registry's", () => {
    const { rfp, value, sites } = setup();
    const arm = rfp("ARM", "WR Berkley");
    const other = rfp("ARM", "FAU");
    const health = rfp("HCRCM", "Denver Health");
    value("line_of_business", "ARM", "12", 12);
    value("rfp", arm.rfp_id, "14", 14);

    expect(sites(arm.rfp_id).fact).toMatchObject({ value_text: "14", source: RFP_VALUE });
    expect(sites(other.rfp_id).fact).toMatchObject({ value_text: "12", source: `${LOB_VALUE}ARM` });
    expect(sites(health.rfp_id).fact).toMatchObject({ value_text: "20+", source: "registry" });
    expect(sites(arm.rfp_id).superseded).toMatchObject({ fact_id: "sites", value_text: "20+" });
    // No RFP is the registry subject.
    expect(sites(null).fact.value_text).toBe("20+");
  });

  it("finds the certifications row from rows already loaded, keeping their type", () => {
    const rows = [row("certs", "Certifications", "SOC 2"), row("certs-d1", "Certifications", "SOC 2, PCI", "demo_overlay")];
    expect(certificationsFact(rows)?.fact_id).toBe("certs-d1");
    expect(certificationsFact([row("sites", "Number of sites", "20+")])).toBeUndefined();
  });
});
