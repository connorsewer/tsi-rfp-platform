import fs from "node:fs";
import path from "node:path";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { certificationCheck } from "@/lib/governance/certifications";
import { readCertificationSet } from "@/lib/governance/certifications-fact";
import { factsInForce } from "@/lib/governance/registry";
import { refreshFactLinks } from "@/lib/library/fact-links";
import { addFact, changeFactValue } from "./stewardship";
import { seedCertifications, setCertification } from "./certification-acts";
import { certificationOf, certificationText } from "./certification";
import { deleteFact, factDeletePreview, undoFactDelete } from "./delete";
import { REGISTRY_REVERSERS } from "./registry-undo";
import { standardByKey } from "@/lib/governance/standards";
import { monthDayYear } from "@/lib/format/date";

const by = { principal: { person_id: "writer.one", actor_id: "writer.one", role: "writer", via: "button", correlation_id: "u" }, undoes_turn: "t1" } as unknown as Parameters<(typeof REGISTRY_REVERSERS)["fact.value_changed"]>[2];
const principal = { person_id: "writer.one", actor_id: "writer.one", role: "writer", via: "button", correlation_id: "del-1" } as unknown as Parameters<typeof deleteFact>[1];

function seeded(): Db {
  const db = openDb(":memory:");
  for (const person_id of ["keeper.one", "approver.one", "writer.one"]) db.insert(S.people).values({ person_id, name: person_id }).onConflictDoNothing().run();
  const lines = seedCertifications(db, { owner_id: null, actor_id: "approver.one", apply: true });
  expect(lines.every((l) => l.outcome === "add")).toBe(true);
  return db;
}

function answer(db: Db, title: string, body: string): string {
  return db.insert(S.content_items).values({ title, content_type: "atomic_answer", content_text_or_reference: body, content_hash: `h-${title}`, origin: "responsive_export" }).returning().get().content_item_id;
}

const linksOf = (db: Db, id: string) => db.select().from(S.fact_links).where(eq(S.fact_links.content_item_id, id)).all();
const factOf = (db: Db, key: string) => db.select().from(S.fact_certifications).where(eq(S.fact_certifications.standard, key)).get()!.fact_id;

describe("one fact per certification (D-553)", () => {
  it("day one: changing PCI DSS reads again only the answers that name PCI, and HITRUST and ISO 27001 stay flagged with no list", () => {
    const db = seeded();
    const pci = answer(db, "pci", "TSI is PCI DSS 4.0 compliant.");
    const soc = answer(db, "soc", "TSI holds a SOC 2 Type II report.");
    refreshFactLinks(db);
    const socLinks = linksOf(db, soc);
    expect(socLinks.map((l) => l.fact_id)).toEqual([factOf(db, "soc_2")]);
    expect(linksOf(db, pci).map((l) => l.fact_id)).toEqual([factOf(db, "pci_dss")]);

    const r = setCertification(db, { standard: "pci_dss", status: "held", version: "4.0.1", valid_through: null, where: "New AOC", actor_id: "keeper.one" });
    expect(r).toMatchObject({ ok: true });
    expect(r.ok && r.message).toContain("1 library answer was read again");
    expect(linksOf(db, soc)).toEqual(socLinks);

    const held = readCertificationSet(db);
    expect(db.select().from(S.facts_registry).all().some((f) => f.label === "Certifications")).toBe(false);
    expect(certificationCheck("TSI is HITRUST certified.", held).map((f) => f.verdict)).toEqual(["blocked"]);
    expect(certificationCheck("TSI is ISO 27001 certified.", held).map((f) => f.verdict)).toEqual(["blocked"]);
    expect(certificationCheck("TSI is aligned with ISO 27001.", held).map((f) => f.verdict)).toEqual(["amber"]);
    // The check's flags name the fact they rest on.
    expect(certificationCheck("TSI is HITRUST certified.", held)[0].fact_id).toBe(factOf(db, "hitrust"));
  });

  it("writes the words from the status, so the check and the words never disagree", () => {
    const iso = standardByKey("iso_27001")!;
    expect(certificationText(standardByKey("pci_dss")!, { status: "held", version: "4.0", valid_through: "2027-03-31" }, "Level 1 service provider")).toBe(
      `PCI DSS 4.0. Held. Valid through ${monthDayYear("2027-03-31")}. Level 1 service provider.`,
    );
    expect(certificationText(iso, { status: "aligned", version: null, valid_through: null })).toBe("ISO 27001 aligned. Not certified.");
    expect(certificationText(standardByKey("hitrust")!, { status: "not_held", version: null, valid_through: null })).toBe("HITRUST. Not held.");
  });

  it("a person marking ISO 27001 held lifts its flag; Undo puts the status and the words back together", () => {
    const db = seeded();
    const id = factOf(db, "iso_27001");
    const r = setCertification(db, { standard: "iso_27001", status: "held", version: null, valid_through: null, where: "Certificate received", actor_id: "keeper.one" });
    expect(r.ok).toBe(true);
    expect(certificationCheck("TSI is ISO 27001 certified.", readCertificationSet(db))).toEqual([]);

    const e = db.select().from(S.workflow_events).where(eq(S.workflow_events.event_type, "fact.value_changed")).all().at(-1)!;
    expect(REGISTRY_REVERSERS["fact.value_changed"](db, e, by)).toEqual({ ok: true });
    expect(certificationOf(db, id)?.status).toBe("aligned");
    expect(db.select().from(S.facts_registry).where(eq(S.facts_registry.fact_id, id)).get()!.value_text).toBe("ISO 27001 aligned. Not certified.");
    expect(certificationCheck("TSI is ISO 27001 certified.", readCertificationSet(db)).map((f) => f.verdict)).toEqual(["blocked"]);
  });

  it("a value typed as words (the general form, Ask) sets the status from the words, in the same act", () => {
    const db = seeded();
    const id = factOf(db, "nist_csf");
    expect(changeFactValue(db, { fact_id: id, value_text: "NIST CSF 2.0 aligned", where: "Keeper, email", actor_id: "keeper.one" }).ok).toBe(true);
    expect(certificationOf(db, id)).toMatchObject({ status: "aligned", version: "2.0" });
  });

  it("words with no status word keep the status; ISO 27001 typed as held is held, on either path (Code M1)", () => {
    const db = seeded();
    const pci = factOf(db, "pci_dss");
    expect(changeFactValue(db, { fact_id: pci, value_text: "PCI DSS 4.0. Held. No exceptions noted.", where: "AOC", actor_id: "keeper.one" }).ok).toBe(true);
    expect(certificationOf(db, pci)).toMatchObject({ status: "held", version: "4.0" });
    expect(changeFactValue(db, { fact_id: pci, value_text: "PCI DSS 4.0, Level 1, renewal under way", where: "AOC", actor_id: "keeper.one" }).ok).toBe(true);
    expect(certificationOf(db, pci)?.status).toBe("held");
    const iso = factOf(db, "iso_27001");
    expect(changeFactValue(db, { fact_id: iso, value_text: "ISO 27001 held, certificate 2027", where: "Certificate", actor_id: "keeper.one" }).ok).toBe(true);
    expect(certificationOf(db, iso)?.status).toBe("held");
    expect(certificationCheck("TSI is ISO 27001 certified.", readCertificationSet(db))).toEqual([]);
  });

  it("adding a certification reads the answers that name it again, at once (Code M2)", () => {
    const db = seeded();
    const id = answer(db, "cjis", "TSI meets CJIS requirements.");
    refreshFactLinks(db);
    expect(linksOf(db, id)).toEqual([]);
    const r = setCertification(db, { standard: "cjis", status: "held", version: null, valid_through: null, where: "Keeper, email", actor_id: "keeper.one" });
    expect(r.ok && r.message).toContain("1 library answer was read again");
    expect(linksOf(db, id).map((l) => l.fact_id)).toEqual([factOf(db, "cjis")]);
  });

  it("deleting HITRUST cannot soften the check, says what the check does after, and Undo puts the status back", () => {
    const db = seeded();
    const id = factOf(db, "hitrust");
    expect(factDeletePreview(db, id)!.check_after).toBe("After this, Signet treats HITRUST as not held, and flags any claim of it.");
    const r = deleteFact(db, principal, { fact_id: id });
    expect(r.ok).toBe(true);
    expect(certificationOf(db, id)).toBeUndefined();
    expect(certificationCheck("TSI is HITRUST certified.", readCertificationSet(db)).map((f) => f.verdict)).toEqual(["blocked"]);
    expect(undoFactDelete(db, principal, { batch: "del-1" }).ok).toBe(true);
    expect(certificationOf(db, id)).toMatchObject({ standard: "hitrust", status: "not_held" });
  });

  it("Undo of a delete says so when another fact took the certification while it was gone", () => {
    const db = seeded();
    const id = factOf(db, "hitrust");
    expect(deleteFact(db, principal, { fact_id: id }).ok).toBe(true);
    expect(addFact(db, { label: "HITRUST CSF", value_text: "HITRUST not held", where: "Keeper, email", owner_id: null, actor_id: "keeper.one", certification: { standard: "hitrust", status: "not_held", version: null, valid_through: null } }).ok).toBe(true);
    const other = factOf(db, "hitrust");
    const r = undoFactDelete(db, principal, { batch: "del-1" });
    expect(r.ok).toBe(true);
    expect(r.message).toContain("Another fact now holds that certification");
    expect(certificationOf(db, id)).toBeUndefined();
    expect(factOf(db, "hitrust")).toBe(other);
  });

  it("seeds once: a second run keeps every fact as it is, unconfirmed until the keeper confirms", () => {
    const db = seeded();
    expect(seedCertifications(db, { owner_id: null, actor_id: "approver.one", apply: true }).map((l) => l.outcome)).toEqual(Array(7).fill("kept"));
    expect(db.select().from(S.fact_stewardship).all().every((s) => s.confirmed_at === null)).toBe(true);
    // The certification's version is not a figure for the number check.
    expect(db.select().from(S.facts_registry).all().every((f) => f.value_number === null)).toBe(true);
  });

  it("retires the one-line list from every list once the facts are seeded", () => {
    const db = openDb(":memory:");
    db.insert(S.facts_registry).values({ fact_id: "demo-d3-certifications", label: "Certifications", value_text: "SOC 2 Type II", source: "demo_overlay", governance: "approved" }).run();
    db.insert(S.people).values({ person_id: "approver.one", name: "approver.one" }).run();
    expect(factsInForce(db).map((f) => f.label)).toContain("Certifications");
    expect(factDeletePreview(db, "demo-d3-certifications")!.check_reads_it).toBe(true);
    seedCertifications(db, { owner_id: null, actor_id: "approver.one", apply: true });
    expect(factsInForce(db).map((f) => f.label)).not.toContain("Certifications");
    expect(factDeletePreview(db, "demo-d3-certifications")!.check_reads_it).toBe(false);
  });

  it("M4: no code outside the one reader finds certifications by the old list's name", () => {
    const root = path.resolve(__dirname, "../..");
    const hits: string[] = [];
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (/\.tsx?$/.test(e.name) && !/\.(test|spec)\.tsx?$/.test(e.name) && /label\s*===\s*"Certifications"|"Certifications"\)/.test(fs.readFileSync(p, "utf8"))) hits.push(path.relative(root, p));
      }
    };
    walk(root);
    expect(hits).toEqual([]);
  });
});
