import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { Principal } from "@/lib/actions/principal";
import { openDb, type Db } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { certificationCheck } from "@/lib/governance/certifications";
import { certificationsForRfp, readCertificationSet } from "@/lib/governance/certifications-fact";
import { refreshFactLinks } from "@/lib/library/fact-links";
import { contentHash } from "@/lib/retrieve/import";
import { seedCertifications, setCertification, setCompanyCertification } from "./certification-acts";
import { undoFactValue } from "./registry-undo";
import { certificationOf } from "./certification";
import { setCompanyValue, undoCompanyValue } from "./company-value";
import { deleteFact, undoFactDelete } from "./delete";
import { factsFor, REGISTRY_SUBJECT, type FactSubject } from "./resolve";
import { factValues, removeFactValue } from "./fact-home";
import { shownLabel } from "@/lib/activity/undid";
import { certificationSetRows, libraryFactRows } from "./registry-rows";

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

  it("TSI Canada adds a standard the U.S. set does not have, with no U.S. position invented; a U.S. position added later has its own Undo", () => {
    const db = seeded();
    const r = setCompanyCertification(db, as("writer.one"), { company: "TSI_CANADA", standard: "cjis", status: "held", version: null, valid_through: null, where: "Canada audit letter" });
    if (!r.ok || !r.fact_id) throw new Error(r.ok ? "no fact" : r.message);
    expect(r.message).toBe("Added CJIS for TSI Canada.");
    expect(certificationOf(db, r.fact_id)).toBeUndefined();
    expect(certificationOf(db, r.fact_id, "TSI_CANADA")).toMatchObject({ standard: "cjis", status: "held" });
    expect(db.select().from(S.facts_registry).where(eq(S.facts_registry.fact_id, r.fact_id)).get()?.value_text).toBe("Not in the TSI U.S. set.");
    const claim = "TSI is CJIS compliant.";
    expect(verdicts(db, CANADA, claim)).toEqual([]);
    // Not in TSI's set: a U.S. bid that names it is flagged for a person, never blocked.
    expect(verdicts(db, REGISTRY_SUBJECT, claim)).toEqual(["amber"]);

    const us = setCertification(db, { standard: "cjis", status: "not_held", version: null, valid_through: null, where: "Security lead", actor_id: "writer.one" });
    if (!us.ok || !us.batch) throw new Error(us.ok ? "no batch" : us.message);
    expect(certificationOf(db, r.fact_id)).toMatchObject({ status: "not_held" });
    expect(verdicts(db, REGISTRY_SUBJECT, claim)).toEqual(["blocked"]);
    expect(undoFactValue(db, as("writer.one"), { batch: us.batch }).ok).toBe(true);
    expect(certificationOf(db, r.fact_id)).toBeUndefined();
    expect(certificationOf(db, r.fact_id, "TSI_CANADA")).toMatchObject({ status: "held" });
  });

  it("a TSI Canada position shows in its set, not as a value that differs from the registry, and is not taken back from there", () => {
    const db = seeded();
    const r = setCompanyCertification(db, as("writer.one"), { company: "TSI_CANADA", standard: "soc_2", status: "held", version: null, valid_through: null, where: "Canada audit letter" });
    expect(r.ok).toBe(true);
    const fact_id = factOf(db, "soc_2");
    expect(factValues(db).map((v) => v.fact_id)).not.toContain(fact_id);
    expect(removeFactValue(db, { fact_id, scope: "entity", scope_id: "TSI_CANADA", actor_id: "writer.one" })).toMatchObject({ ok: false });
    expect(certificationOf(db, fact_id, "TSI_CANADA")).toMatchObject({ status: "held" });
  });

  it("day one (Code MUST): a fact only TSI Canada has never reaches a U.S. reader, and a U.S. add later goes on the same fact", () => {
    const db = openDb(":memory:");
    for (const person_id of ["writer.one"]) db.insert(S.people).values({ person_id, name: person_id }).run();
    const r = setCompanyCertification(db, as("writer.one"), { company: "TSI_CANADA", standard: "hitrust", status: "held", version: null, valid_through: null, where: "Canada audit letter" });
    if (!r.ok || !r.fact_id) throw new Error(r.ok ? "no fact" : r.message);
    const US: FactSubject = { rfp_id: null, company: null, line: "healthcare" };
    const labels = (subject: FactSubject) => factsFor(db, subject).map((c) => c.label);
    expect(labels(REGISTRY_SUBJECT)).not.toContain("HITRUST");
    expect(labels(US)).not.toContain("HITRUST");
    // Never Held for TSI: HITRUST's default with no position is "not held" (D-553), so the claim is stopped for a person.
    expect(verdicts(db, REGISTRY_SUBJECT, "TSI is HITRUST certified.")).toEqual(["blocked"]);
    expect(verdicts(db, REGISTRY_SUBJECT, "TSI is CJIS compliant.")).toEqual(["amber"]);
    expect(factsFor(db, CANADA).find((c) => c.label === "HITRUST")?.fact.value_text).toContain("Held");
    expect(verdicts(db, CANADA, "TSI is HITRUST certified.")).toEqual([]);

    const us = setCertification(db, { standard: "hitrust", status: "not_held", version: null, valid_through: null, where: "Security lead", actor_id: "writer.one" });
    expect(us.ok).toBe(true);
    expect(db.select().from(S.facts_registry).all().filter((f) => f.label === "HITRUST")).toHaveLength(1);
    expect(factsFor(db, US).find((c) => c.label === "HITRUST")?.fact.fact_id).toBe(r.fact_id);
  });

  it("a TSI Canada reader does not borrow a U.S. position its own set does not have", () => {
    const db = seeded();
    expect(factsFor(db, CANADA).map((c) => c.label)).not.toContain("FISMA");
    expect(factsFor(db, REGISTRY_SUBJECT).map((c) => c.label)).toContain("FISMA");
  });

  it("each set's row on Facts counts only its own answers: a Canada conflict is never shown as a U.S. one (Design MUST 2)", () => {
    const db = seeded();
    setCompanyCertification(db, as("writer.one"), { company: "TSI_CANADA", standard: "soc_2", status: "not_held", version: null, valid_through: null, where: "Canada security lead" });
    const claim = "TSI holds a SOC 2 Type II report.";
    const entry = (title: string, tags: string[]) =>
      db.insert(S.content_items).values({ title, content_type: "atomic_answer", content_text_or_reference: claim, content_hash: contentHash(title, claim), origin: "responsive_export", line_of_business_tags: tags }).run();
    entry("Security (Canada)", ["ARM", "TSI_CANADA"]);
    entry("Security", ["ARM"]);
    entry("Security, second", ["ARM"]);
    refreshFactLinks(db);
    const fact_id = factOf(db, "soc_2");
    const rows = libraryFactRows(db);
    const us = rows.find((r) => r.fact_id === fact_id)!;
    expect(us.library).toEqual({ answers: 2, disagree: 0 });
    expect(us.disagreeing ?? []).toEqual([]);
    const canada = certificationSetRows(db, rows)[0].rows.find((r) => r.fact_id === fact_id)!;
    expect(canada.library).toEqual({ answers: 1, disagree: 1 });
    expect(canada.disagreeing?.map((a) => a.title)).toEqual(["Security (Canada)"]);
  });

  it("Activity names the set a change was made in", () => {
    const db = seeded();
    setCompanyCertification(db, as("writer.one"), { company: "TSI_CANADA", standard: "soc_2", status: "held", version: null, valid_through: null, where: "" });
    const last = () => db.select().from(S.workflow_events).where(eq(S.workflow_events.event_type, "fact.company_value_set")).all().at(-1)!;
    expect(shownLabel(last())).toBe("Set SOC 2 Type II to Held for TSI Canada");
    setCompanyValue(db, as("writer.one"), { fact_id: factOf(db, "soc_2"), company: "TSI_CANADA", value_text: null, where: "" });
    expect(shownLabel(last())).toBe("Took SOC 2 Type II off TSI Canada's set");
    setCertification(db, { standard: "soc_2", status: "not_held", version: null, valid_through: null, where: "", actor_id: "writer.one" });
    const us = db.select().from(S.workflow_events).where(eq(S.workflow_events.event_type, "fact.value_changed")).all().at(-1)!;
    expect(shownLabel(us)).toBe("Set SOC 2 Type II to Not held for TSI U.S.");
  });

  it("a TSI Canada bid naming FISMA, which only the U.S. set has, is flagged and never reads Held (Design MUST 2)", () => {
    const db = seeded();
    const flags = certificationCheck("TSI is FISMA compliant.", readCertificationSet(db, CANADA));
    expect(flags.map((f) => f.verdict)).toEqual(["amber"]);
    expect(flags[0].detail).toContain('TSI Canada has no "FISMA" in Facts');
    expect(verdicts(db, REGISTRY_SUBJECT, "TSI is FISMA compliant.")).toEqual([]);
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

describe("D-618 certifications have one home on Library › Facts", () => {
  it("lists the old one-line list in the U.S. set while the check reads it, and not at all once a certification has its own fact", () => {
    const db = openDb(":memory:");
    db.insert(S.people).values({ person_id: "approver.one", name: "approver.one" }).onConflictDoNothing().run();
    db.insert(S.facts_registry).values({ fact_id: "certs", label: "Certifications", value_text: "SOC 2 Type II; ISO 27001 aligned (not certified)", source: "registry", governance: "verified", as_of: "2026-01-01" }).run();
    expect(libraryFactRows(db).find((r) => r.fact_id === "certs")?.certification_list).toBe(true);
    seedCertifications(db, { owner_id: null, actor_id: "approver.one", apply: true });
    expect(libraryFactRows(db).some((r) => r.fact_id === "certs")).toBe(false);
    expect(libraryFactRows(db).some((r) => r.certification_list)).toBe(false);
  });
});
