import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { Principal } from "@/lib/actions/principal";
import { openDb, type Db } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { refreshFactLinks } from "@/lib/library/fact-links";
import { createContentItem } from "@/lib/library/edit";
import { seedCertifications, setCertification, setCompanyCertification } from "./certification-acts";
import { setCompanyValue, undoCompanyValue } from "./company-value";
import { deleteFact, undoFactDelete } from "./delete";
import { undoFactValue } from "./registry-undo";

/** Every Facts act and its Undo leaves nothing for the links backstop, for TSI U.S. and TSI Canada answers alike. */
let n = 0;
const as = (actor_id: string): Principal => ({ person_id: actor_id, actor_id, role: "writer", via: "button", correlation_id: `c-${++n}` });

const BODIES = [
  "TSI holds a SOC 2 Type II report and a SOC 1 Type II report.",
  "TSI is ISO 27001 certified.",
  "Our controls are aligned with ISO 27001 and NIST CSF 2.0.",
  "TSI is PCI DSS 4.0 compliant and follows HIPAA.",
  "TSI is HITRUST certified. We are FISMA compliant.",
  "We hold SOC 1 and SOC 2 reports.",
  "Our hosting is FedRAMP authorized.",
];

function seeded(): Db {
  const db = openDb(":memory:");
  for (const person_id of ["approver.one", "writer.one"]) db.insert(S.people).values({ person_id, name: person_id }).onConflictDoNothing().run();
  seedCertifications(db, { owner_id: null, actor_id: "approver.one", apply: true });
  for (const [i, body] of BODIES.entries()) {
    for (const lines of [[], ["TSI_CANADA"]]) {
      const r = createContentItem(db, { title: `Answer ${i + 1}${lines.length ? " (Canada)" : ""}`, body, actor_id: "writer.one", line_of_business_tags: lines });
      if (!r.ok) throw new Error(r.message);
    }
  }
  return db;
}

const factOf = (db: Db, standard: string) =>
  db.select().from(S.fact_certifications).where(and(eq(S.fact_certifications.standard, standard), eq(S.fact_certifications.company, "TSI"))).get()!.fact_id;
const cert = (status: "held" | "not_held" | "aligned", version: string | null = null) => ({ status, version, valid_through: null, where: "" });
const batchOf = (r: { ok: boolean; message: string }) => {
  expect(r).toMatchObject({ ok: true });
  return (r as unknown as { batch: string }).batch;
};

describe("every Facts act leaves nothing for the fact links backstop", () => {
  it("certification acts and their Undo, for TSI U.S. and TSI Canada answers", () => {
    const db = seeded();
    const steps: Array<[string, () => { ok: boolean; message: string }]> = [];
    const step = (name: string, act: () => { ok: boolean; message: string }) => steps.push([name, act]);
    let batch = "";

    step("TSI Canada gets its first SOC 2 position", () => setCompanyCertification(db, as("writer.one"), { company: "TSI_CANADA", standard: "soc_2", ...cert("held") }));
    step("TSI Canada's SOC 2 changes to not held", () => {
      const r = setCompanyCertification(db, as("writer.one"), { company: "TSI_CANADA", standard: "soc_2", ...cert("not_held") });
      batch = batchOf(r);
      return r;
    });
    step("Undo of that change", () => undoCompanyValue(db, as("writer.one"), { batch }));
    step("TSI Canada's SOC 2 value taken back", () => setCompanyValue(db, as("writer.one"), { fact_id: factOf(db, "soc_2"), company: "TSI_CANADA", value_text: null, where: "" }));
    step("SOC 2 deleted", () => {
      const r = deleteFact(db, as("writer.one"), { fact_id: factOf(db, "soc_2") });
      batch = batchOf(r);
      return r;
    });
    step("Undo of the delete", () => undoFactDelete(db, as("writer.one"), { batch }));
    step("SOC 2 deleted again", () => deleteFact(db, as("writer.one"), { fact_id: factOf(db, "soc_2") }));
    step("SOC 2 added again", () => setCertification(db, { standard: "soc_2", ...cert("held"), actor_id: "writer.one" }));
    step("HIPAA changes to not held", () => {
      const r = setCertification(db, { standard: "hipaa", ...cert("not_held"), actor_id: "writer.one" });
      batch = batchOf(r);
      return r;
    });
    step("Undo of the HIPAA change", () => undoFactValue(db, as("writer.one"), { batch }));
    step("SOC 1 added for TSI U.S.", () => setCertification(db, { standard: "soc_1", ...cert("held"), actor_id: "writer.one" }));
    step("TSI Canada gets PCI DSS", () => setCompanyCertification(db, as("writer.one"), { company: "TSI_CANADA", standard: "pci_dss", ...cert("held", "4.0") }));
    step("TSI Canada gets SOC 1", () => setCompanyCertification(db, as("writer.one"), { company: "TSI_CANADA", standard: "soc_1", ...cert("held") }));
    step("TSI Canada gets ISO 27001", () => setCompanyCertification(db, as("writer.one"), { company: "TSI_CANADA", standard: "iso_27001", ...cert("held") }));
    step("TSI U.S. ISO 27001 changes to held", () => setCertification(db, { standard: "iso_27001", ...cert("held"), actor_id: "writer.one" }));
    step("FedRAMP, a standard only TSI Canada has, added for TSI Canada", () => setCompanyCertification(db, as("writer.one"), { company: "TSI_CANADA", standard: "fedramp", ...cert("not_held") }));
    step("FedRAMP then gets its first TSI U.S. position", () => setCertification(db, { standard: "fedramp", ...cert("held"), actor_id: "writer.one" }));

    expect(refreshFactLinks(db).changed).toEqual([]);
    for (const [name, act] of steps) {
      expect(act(), name).toMatchObject({ ok: true });
      expect.soft(refreshFactLinks(db).changed, `${name} left fact links out of date`).toEqual([]);
    }
  });

  it("a change to TSI's SOC 2 reads only the answers that read TSI's set, not TSI Canada's", () => {
    const db = seeded();
    setCompanyCertification(db, as("writer.one"), { company: "TSI_CANADA", standard: "soc_2", ...cert("held") });
    const r = setCertification(db, { standard: "soc_2", ...cert("not_held"), actor_id: "writer.one" });
    expect(r.message).toContain("2 library answers were read again");
    const stamped = db.select().from(S.content_items).all().filter((c) => (c.metadata as { fact_change?: { to: string } } | null)?.fact_change?.to.includes("Not held"));
    expect(stamped.map((c) => c.title).sort()).toEqual(["Answer 1", "Answer 6"]);
  });
});
