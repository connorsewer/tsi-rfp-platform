import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runAction, type ActionDef } from "@/lib/actions/define";
import type { Principal } from "@/lib/actions/principal";
import { REGISTRY } from "@/lib/actions/registry";
import { endTurn, openConversation, startTurn } from "@/lib/ask/store";
import { undoTurn } from "@/lib/ask/undo";
import { openDb, type Db } from "@/lib/domain/db";
import { fact_certifications, facts_registry, people } from "@/lib/domain/schema";
import { writeFactRows } from "@/lib/retrieve/import";
import { deleteFact, undoFactDelete } from "./delete";
import { addSection, factSections, placeFacts, removeSection, renameSection, reorderSection, sectionOf, undoSectionBatch } from "./sections";

// D-637. Sections on Library › Facts: headings the team makes and the facts in them.
let n = 0;
const at = (): Principal => ({ person_id: "p-lead", actor_id: "lead.one", role: "writer", via: "button", correlation_id: `fact_section-${++n}` });

const fact = (fact_id: string, label: string, value_text: string) => ({ fact_id, label, value_text, value_number: null, unit: null, source: "registry" as const, governance: "verified", as_of: null, note: null });
const FACTS = [fact("hc", "Company headcount", "4,900"), fact("hc-us", "Headcount, U.S. agents", "3,100"), fact("rev", "Company revenue 2021", "$398M"), fact("cert", "PCI DSS", "Held")];

let db: Db;
beforeEach(() => {
  db = openDb(":memory:");
  db.insert(people).values({ person_id: "p-lead", name: "Lead One" }).run();
  db.insert(facts_registry).values(FACTS).run();
  db.insert(fact_certifications).values({ fact_id: "cert", standard: "pci_dss", status: "held" }).run();
});

const names = () => factSections(db).map((s) => `${s.name}:${s.fact_ids.sort().join(",")}`);

describe("fact sections (D-637)", () => {
  it("a fact keeps its section through the KB import, and removing the section never deletes a fact; Undo brings both back", () => {
    addSection(db, at(), { name: "Headcount" });
    expect(placeFacts(db, at(), { fact_ids: ["hc", "hc-us"], section: "headcount" }).ok).toBe(true);

    // The import writes every registry row again, by the same ids.
    writeFactRows(db, FACTS, { actor_id: "ingest.import" });
    expect(names()).toEqual(["Headcount:hc,hc-us"]);

    const p = at();
    expect(removeSection(db, p, { section: "Headcount" }).message).toBe("Section “Headcount” removed. Its 2 facts are under Other facts now.");
    expect(names()).toEqual([]);
    expect(db.select().from(facts_registry).all()).toHaveLength(4);
    expect(sectionOf(db, "hc")).toBeNull();

    expect(undoSectionBatch(db, at(), { batch: p.correlation_id }).ok).toBe(true);
    expect(names()).toEqual(["Headcount:hc,hc-us"]);
  });

  it("a fact deleted from a section comes back into it with Undo", () => {
    addSection(db, at(), { name: "Headcount" });
    placeFacts(db, at(), { fact_ids: ["hc"], section: "Headcount" });
    const del = deleteFact(db, { ...at(), role: "super_admin" }, { fact_id: "hc" });
    if (!del.ok) throw new Error(del.message);
    expect(names()).toEqual(["Headcount:"]);
    expect(undoFactDelete(db, at(), { batch: del.batch }).ok).toBe(true);
    expect(sectionOf(db, "hc")?.name).toBe("Headcount");
  });

  it("a fact sits in one section at most: placing it again moves it, and Undo moves it back", () => {
    addSection(db, at(), { name: "Headcount" });
    addSection(db, at(), { name: "TSI Canada" });
    placeFacts(db, at(), { fact_ids: ["hc"], section: "Headcount" });
    const p = at();
    expect(placeFacts(db, p, { fact_ids: ["hc"], section: "TSI Canada" }).message).toBe("Moved “Company headcount” to TSI Canada.");
    expect(names()).toEqual(["Headcount:", "TSI Canada:hc"]);
    undoSectionBatch(db, at(), { batch: p.correlation_id });
    expect(names()).toEqual(["Headcount:hc", "TSI Canada:"]);
    // A null section takes it out, under Other facts.
    placeFacts(db, at(), { fact_ids: ["hc"], section: null });
    expect(sectionOf(db, "hc")).toBeNull();
  });

  it("an Undo never moves a fact someone moved again since", () => {
    addSection(db, at(), { name: "Headcount" });
    addSection(db, at(), { name: "Locations" });
    const first = at();
    placeFacts(db, first, { fact_ids: ["hc", "hc-us"], section: "Headcount" });
    placeFacts(db, at(), { fact_ids: ["hc"], section: "Locations" });
    expect(undoSectionBatch(db, at(), { batch: first.correlation_id }).ok).toBe(true);
    expect(names()).toEqual(["Headcount:", "Locations:hc"]);
  });

  it("certifications keep their own group", () => {
    addSection(db, at(), { name: "Headcount" });
    expect(placeFacts(db, at(), { fact_ids: ["cert"], section: "Headcount" })).toEqual({ ok: false, message: "Certifications keep their own group, so they are not put in a section." });
    expect(placeFacts(db, at(), { fact_ids: ["cert", "hc"], section: "Headcount" }).message).toBe("Moved “Company headcount” to Headcount. Certifications keep their own group, so they are not put in a section.");
  });

  it("names are unique without case, and the built-in groups' names are taken", () => {
    addSection(db, at(), { name: "Headcount" });
    expect(addSection(db, at(), { name: "  headcount " }).message).toBe("There is already a section named “Headcount”.");
    expect(addSection(db, at(), { name: "Other facts" }).ok).toBe(false);
    expect(addSection(db, at(), { name: "certifications" }).ok).toBe(false);
  });

  it("rename and reorder keep the facts and the order whole, each with Undo", () => {
    for (const name of ["Company Revenue", "DebtNext", "Headcount"]) addSection(db, at(), { name });
    placeFacts(db, at(), { fact_ids: ["rev"], section: "Company Revenue" });
    const r = at();
    renameSection(db, r, { section: "company revenue", name: "Revenue" });
    const o = at();
    reorderSection(db, o, { section: "Headcount", position: 1 });
    expect(names()).toEqual(["Headcount:", "Revenue:rev", "DebtNext:"]);
    expect(factSections(db).map((s) => s.position)).toEqual([1, 2, 3]);
    undoSectionBatch(db, at(), { batch: o.correlation_id });
    undoSectionBatch(db, at(), { batch: r.correlation_id });
    expect(names()).toEqual(["Company Revenue:rev", "DebtNext:", "Headcount:"]);
  });

  it("Undo of an added section stays refused once facts are in it", () => {
    const p = at();
    addSection(db, p, { name: "UAS" });
    placeFacts(db, at(), { fact_ids: ["hc"], section: "UAS" });
    expect(undoSectionBatch(db, at(), { batch: p.correlation_id })).toEqual({ ok: false, message: "The section “UAS” has facts in it now, so it stays. Remove it to put them under Other facts." });
  });

  it("an Undo that cannot take back all of a press takes back none of it", () => {
    // One press that added a section and filled it; then someone else put another fact in.
    const p = at();
    addSection(db, p, { name: "UAS" });
    placeFacts(db, p, { fact_ids: ["hc"], section: "UAS" });
    placeFacts(db, at(), { fact_ids: ["rev"], section: "UAS" });
    expect(undoSectionBatch(db, at(), { batch: p.correlation_id }).ok).toBe(false);
    // The press's own move stays too: nothing of it was undone.
    expect(names()).toEqual(["UAS:hc,rev"]);
  });

  describe("by Ask", () => {
    beforeEach(() => {
      vi.stubEnv("ASK", "on");
      vi.stubEnv("CSP", "enforce");
      vi.stubEnv("ASK_ACTS", "on");
    });
    afterEach(() => vi.unstubAllEnvs());
    it("takes the same acts, and Undo this turn takes them back", async () => {
      const base: Principal = { person_id: "p-lead", actor_id: "lead.one", role: "writer", via: "ask", correlation_id: "ask.lead" };
      const opened = openConversation(db, base, { scope: "library", rfp_id: null, title: "Facts" });
      if (!opened.ok) throw new Error(opened.message);
      const started = startTurn(db, base, { conversation_id: opened.conversation.conversation_id, message: [{ type: "text", text: "Make a Headcount section." }], tier: "fast" });
      if (!started.ok) throw new Error(started.message);
      endTurn(db, started.turn_id, "done");
      const turn: Principal = { ...base, correlation_id: started.turn_id, turn_id: started.turn_id };
      expect(await runAction(REGISTRY.fact_section_add as unknown as ActionDef, turn, { name: "Headcount" }, { db })).toMatchObject({ ok: true });
      expect(await runAction(REGISTRY.fact_section_place as unknown as ActionDef, turn, { fact_ids: ["hc", "hc-us"], section: "Headcount" }, { db })).toMatchObject({ ok: true });
      expect(names()).toEqual(["Headcount:hc,hc-us"]);
      expect(undoTurn(db, { ...base, via: "button", correlation_id: "b-1" }, started.turn_id)).toMatchObject({ ok: true, kept: [] });
      expect(names()).toEqual([]);
    });
  });
});
