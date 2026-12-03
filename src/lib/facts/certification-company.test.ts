import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { Principal } from "@/lib/actions/principal";
import { openDb, type Db } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { certificationCheck } from "@/lib/governance/certifications";
import { certificationsForRfp, readCertificationSet } from "@/lib/governance/certifications-fact";
import { refreshFactLinks } from "@/lib/library/fact-links";
import { contentHash } from "@/lib/retrieve/import";
import { seedCertifications, setCompanyCertification } from "./certification-acts";
import { certificationOf } from "./certification";
import { setCompanyValue, undoCompanyValue } from "./company-value";
import { deleteFact, undoFactDelete } from "./delete";
import { REGISTRY_SUBJECT, type FactSubject } from "./resolve";

let n = 0;
const as = (actor_id: string): Principal => ({ person_id: actor_id, actor_id, role: "writer", via: "button", correlation_id: `c-${++n}` });
const CANADA: FactSubject = { rfp_id: null, company: "TSI_CANADA", line: null };

function seeded(): Db {
  const db = openDb(":memory:");
  for (const person_id of ["approver.one", "writer.one"]) db.insert(S.people).values({ person_id, name: person_id }).onConflictDoNothing().run();
  seedCertifications(db, { owner_id: null, actor_id: "approver.one", apply: true });
  return db;
}

const factOf = (db: Db, standard: string) =>
  db.select().from(S.fact_certifications).where(and(eq(S.fact_certifications.standard, standard), eq(S.fact_certifications.company, "TSI"))).get()!.fact_id;
const verdicts = (db: Db, subject: FactSubject, text: string) => certificationCheck(text, readCertificationSet(db, subject)).map((f) => f.verdict);

describe("D-602 a U.S. set and a TSI Canada set of certifications", () => {
  it("day one: the same SOC 2 claim passes for a U.S. bid, is flagged where TSI Canada does not hold it, and is not on file where Canada has no row", () => {
    const db = seeded();
    const claim = "TSI holds a SOC 2 Type II report.";
    // No Canada row yet: never TSI's (U.S.) position, and never a block (D-545).
    expect(verdicts(db, REGISTRY_SUBJECT, claim)).toEqual([]);
    const notOnFile = certificationCheck(claim, readCertificationSet(db, CANADA));
    expect(notOnFile.map((f) => f.verdict)).toEqual(["amber"]);
    expect(notOnFile[0].detail).toContain("TSI Canada has no \"SOC 2\" in Facts. Add it to TSI Canada's certifications in Facts");

    const r = setCompanyCertification(db, as("writer.one"), { company: "TSI_CANADA", standard: "soc_2", status: "not_held", version: null, valid_through: null, where: "Canada security lead" });
    expect(r).toMatchObject({ ok: true, message: "TSI Canada now reads SOC 2 Type II. Not held." });
    expect(verdicts(db, CANADA, claim)).toEqual(["blocked"]);
    expect(verdicts(db, CANADA, "TSI aligns with SOC 2.")).toEqual([]);
    // The U.S. set is TSI's alone.
    expect(verdicts(db, REGISTRY_SUBJECT, claim)).toEqual([]);
    expect(certificationOf(db, factOf(db, "soc_2"))).toMatchObject({ status: "held" });
  });

  it("a TSI Canada bid and a TSI Canada library answer read the Canada set; TSI's bids and answers read the U.S. set", () => {
    const db = seeded();
    setCompanyCertification(db, as("writer.one"), { company: "TSI_CANADA", standard: "soc_2", status: "not_held", version: null, valid_through: null, where: "" });
    const claim = "TSI holds a SOC 2 Type II report.";
    const bid = (entity: "TSI" | "TSI_CANADA") => db.insert(S.rfp_opportunities).values({ rfp_name: `Invented ${entity}`, issuer_name: "Invented Agency", line_of_business: "ARM", entity }).returning().get().rfp_id;
    expect(certificationCheck(claim, certificationsForRfp(db, bid("TSI_CANADA"))).map((f) => f.verdict)).toEqual(["blocked"]);
    expect(certificationCheck(claim, certificationsForRfp(db, bid("TSI"))).map((f) => f.verdict)).toEqual([]);

    const entry = (title: string, tags: string[]) =>
      db.insert(S.content_items).values({ title, content_type: "atomic_answer", content_text_or_reference: claim, content_hash: contentHash(title, claim), origin: "responsive_export", line_of_business_tags: tags }).returning().get().content_item_id;
    const canada = entry("Security (Canada)", ["ARM", "TSI_CANADA"]);
    const tsi = entry("Security", ["ARM"]);
    refreshFactLinks(db);
    const verdictOf = (id: string) => db.select().from(S.fact_links).where(and(eq(S.fact_links.content_item_id, id), eq(S.fact_links.fact_id, factOf(db, "soc_2")))).all().map((l) => l.verdict);
    expect(verdictOf(canada)).toEqual(["blocked"]);
    expect(verdictOf(tsi)).toEqual(["green"]);
  });

  it("with no certification facts at all, TSI Canada reads neither the old one-line list nor the shipped defaults", () => {
    const db = openDb(":memory:");
    const flags = certificationCheck("TSI is SOC 2 Type II certified.", readCertificationSet(db, CANADA));
    // Flagged for a person (the wording, and that TSI Canada has no SOC 2 in Facts), never blocked.
    expect(flags.every((f) => f.verdict === "amber")).toBe(true);
    expect(flags.some((f) => f.detail.includes("TSI Canada has no"))).toBe(true);
    // The U.S. set still reads the list as code ships it.
    expect(certificationCheck("TSI holds a SOC 2 Type II report.", readCertificationSet(db)).map((f) => f.verdict)).toEqual([]);
  });

  it("DebtNext and VetVantage read TSI's set, and the act refuses a certification of their own", () => {
    const db = seeded();
    const DEBTNEXT: FactSubject = { rfp_id: null, company: "DEBTNEXT", line: null };
    expect(verdicts(db, DEBTNEXT, "TSI holds a SOC 2 Type II report.")).toEqual([]);
    const r = setCompanyValue(db, as("writer.one"), { fact_id: factOf(db, "soc_2"), company: "VETVANTAGE", value_text: "Not held", where: "" });
    expect(r).toEqual({ ok: false, message: "VetVantage reads TSI's certifications. Only TSI Canada keeps its own." });
  });

  it("a TSI Canada word value with no position of its own still counts, its status read from the words", () => {
    const db = seeded();
    db.insert(S.fact_values).values({ fact_id: factOf(db, "soc_2"), scope: "entity", scope_id: "TSI_CANADA", value_text: "SOC 2 Type II. Not held.", set_by: "writer.one" }).run();
    expect(verdicts(db, CANADA, "TSI holds a SOC 2 Type II report.")).toEqual(["blocked"]);
    expect(verdicts(db, REGISTRY_SUBJECT, "TSI holds a SOC 2 Type II report.")).toEqual([]);
  });

  it("HITRUST and ISO 27001 keep their safe default for TSI Canada with no row", () => {
    const db = seeded();
    expect(verdicts(db, CANADA, "TSI is HITRUST certified.")).toEqual(["blocked"]);
    expect(verdicts(db, CANADA, "TSI is ISO 27001 certified.")).toEqual(["blocked"]);
  });

  it("words typed as TSI Canada's value set its status in the same act, and Undo takes the words and the status back together", () => {
    const db = seeded();
    const fact_id = factOf(db, "pci_dss");
    const r = setCompanyValue(db, as("writer.one"), { fact_id, company: "TSI_CANADA", value_text: "Not held", where: "" });
    if (!r.ok) throw new Error(r.message);
    expect(certificationOf(db, fact_id, "TSI_CANADA")).toMatchObject({ standard: "pci_dss", status: "not_held" });
    expect(verdicts(db, CANADA, "TSI is PCI DSS 4.0 compliant.")).toEqual(["blocked"]);

    expect(undoCompanyValue(db, as("writer.one"), { batch: r.batch })).toMatchObject({ ok: true, message: "TSI Canada has no PCI DSS in Facts now." });
    expect(certificationOf(db, fact_id, "TSI_CANADA")).toBeUndefined();
    expect(verdicts(db, CANADA, "TSI is PCI DSS 4.0 compliant.")).toEqual(["amber"]);
  });

  it("taking TSI Canada's value back takes its position off too", () => {
    const db = seeded();
    const fact_id = factOf(db, "hipaa");
    setCompanyCertification(db, as("writer.one"), { company: "TSI_CANADA", standard: "hipaa", status: "held", version: null, valid_through: null, where: "" });
    expect(certificationOf(db, fact_id, "TSI_CANADA")).toMatchObject({ status: "held" });
    expect(setCompanyValue(db, as("writer.one"), { fact_id, company: "TSI_CANADA", value_text: null, where: "" })).toMatchObject({ ok: true, message: "TSI Canada has no HIPAA in Facts now." });
    expect(certificationOf(db, fact_id, "TSI_CANADA")).toBeUndefined();
  });

  it("a standard with no fact is added for TSI (U.S.) first, and nothing is written", () => {
    const db = seeded();
    const r = setCompanyCertification(db, as("writer.one"), { company: "TSI_CANADA", standard: "cjis", status: "held", version: null, valid_through: null, where: "" });
    expect(r).toEqual({ ok: false, message: "Add CJIS for TSI (U.S.) first, as Not held if TSI does not hold it. Then add it for TSI Canada." });
    expect(db.select().from(S.fact_certifications).where(eq(S.fact_certifications.company, "TSI_CANADA")).all()).toEqual([]);
  });

  it("deleting a certification fact takes every company's position, and Undo puts each back", () => {
    const db = seeded();
    const fact_id = factOf(db, "fisma");
    setCompanyCertification(db, as("writer.one"), { company: "TSI_CANADA", standard: "fisma", status: "not_held", version: null, valid_through: null, where: "" });
    const del = deleteFact(db, as("writer.one"), { fact_id });
    if (!del.ok) throw new Error(del.message);
    expect(db.select().from(S.fact_certifications).where(eq(S.fact_certifications.fact_id, fact_id)).all()).toEqual([]);
    expect(undoFactDelete(db, as("writer.one"), { batch: del.batch }).ok).toBe(true);
    expect(certificationOf(db, fact_id)).toMatchObject({ status: "held" });
    expect(certificationOf(db, fact_id, "TSI_CANADA")).toMatchObject({ status: "not_held" });
  });
});
