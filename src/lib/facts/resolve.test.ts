import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { CERTIFICATIONS_LABEL, certificationsFact } from "@/lib/governance/certifications-fact";
import { factCompany, factsFor, LOB_VALUE, REGISTRY_SUBJECT, RFP_VALUE, subjectOfEntry, subjectOfRfp, type FactRow } from "./resolve";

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
  const sites = (rfp_id: string | null) => factsFor(db, subjectOfRfp(db, rfp_id)).find((c) => c.label === "Number of sites")!;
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

  it("names the company a bid reads values for: the bidder, when it keeps its own (D-547)", () => {
    expect(factCompany("TSI_CANADA", "ARM")).toBe("TSI_CANADA");
    expect(factCompany("TSI", "DEBTNEXT")).toBe("DEBTNEXT");
    expect(factCompany(null, "VETVANTAGE")).toBe("VETVANTAGE");
    expect(factCompany("TSI", "ARM")).toBeNull();
    // A bid left on TSI whose line is TSI Canada's reads TSI Canada's values, where 0113 moved them.
    expect(factCompany("TSI", "TSI_CANADA")).toBe("TSI_CANADA");
    expect(factCompany(null, "TSI_CANADA")).toBe("TSI_CANADA");
    // An entity named outright is the bidder, whatever the line.
    expect(factCompany("UAS", "TSI_CANADA")).toBeNull();
    // UAS reads TSI's values until it is asked to keep its own.
    expect(factCompany("UAS", "LOAN_SERVICING")).toBeNull();
    expect(factCompany("TSI", "LOAN_SERVICING")).toBeNull();
  });

  it("gives an entry the one company it is tagged for, and TSI otherwise (D-547)", () => {
    expect(subjectOfEntry(["ARM", "TSI_CANADA"]).company).toBe("TSI_CANADA");
    expect(subjectOfEntry(["DEBTNEXT"]).company).toBe("DEBTNEXT");
    expect(subjectOfEntry(["ARM"]).company).toBeNull();
    expect(subjectOfEntry(["OTHER"]).company).toBeNull();
    expect(subjectOfEntry([]).company).toBeNull();
    expect(subjectOfEntry(null).company).toBeNull();
    // A cross-line article carries every tag: it is about TSI.
    expect(subjectOfEntry(["ARM", "HCRCM", "CXBPO", "DEBTNEXT", "LOAN_SERVICING", "VETVANTAGE", "TSI_CANADA", "OTHER"]).company).toBeNull();
    expect(subjectOfEntry(["LOAN_SERVICING"]).company).toBeNull();
  });

  it("reads a company's own value over its line's, and an RFP's own over both", () => {
    const { db, value, sites } = setup();
    const canada = db.insert(S.rfp_opportunities).values({ rfp_name: "Ontario", issuer_name: "Ontario", line_of_business: "ARM", entity: "TSI_CANADA" }).returning().get();
    value("line_of_business", "ARM", "12", 12);
    expect(sites(canada.rfp_id)).toMatchObject({ fact: { value_text: "20+" }, borrowed_for: "TSI_CANADA" });
    db.insert(S.fact_values).values({ fact_id: "sites", scope: "entity", scope_id: "TSI_CANADA", value_text: "2", value_number: 2, set_by: "test" }).run();
    expect(sites(canada.rfp_id).fact).toMatchObject({ value_text: "2", source: "entity:TSI_CANADA" });
    expect(sites(canada.rfp_id).borrowed_for).toBeUndefined();
    value("rfp", canada.rfp_id, "3", 3);
    expect(sites(canada.rfp_id).fact).toMatchObject({ value_text: "3", source: RFP_VALUE });
  });

  it("reads TSI Canada's value on a bid left on TSI whose line is TSI Canada's (Code review on #1091)", () => {
    const { db, sites } = setup();
    const ontario = db.insert(S.rfp_opportunities).values({ rfp_name: "Ontario", issuer_name: "Ontario", line_of_business: "TSI_CANADA", entity: "TSI" }).returning().get();
    db.insert(S.fact_values).values({ fact_id: "sites", scope: "entity", scope_id: "TSI_CANADA", value_text: "2", value_number: 2, set_by: "test" }).run();
    expect(sites(ontario.rfp_id).fact).toMatchObject({ value_text: "2", source: "entity:TSI_CANADA" });
  });
});
