import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import type { Principal } from "@/lib/actions/principal";
import { checkLibraryFacts } from "@/lib/library/facts-check";
import { contentHash } from "@/lib/retrieve/import";
import { companyValues, setCompanyValue, undoCompanyValue } from "./company-value";
import { factDeletePreview } from "./delete";
import { factsFor } from "./resolve";
import { addFact } from "./stewardship";

let n = 0;
const as = (actor_id: string): Principal => ({ person_id: actor_id, actor_id, role: "writer", via: "button", correlation_id: `t-${++n}` });

function setup() {
  const db = openDb(":memory:");
  const owner = db.insert(S.people).values({ name: "Patty Peterson" }).returning().get();
  const fact_id = addFact(db, { label: "Number of sites", value_text: "20+", unit: "sites", where: "Facilities list, 2026", owner_id: owner.person_id, actor_id: owner.person_id }).fact_id!;
  const sites = () => factsFor(db, { rfp_id: null, company: "TSI_CANADA", line: null }).find((c) => c.label === "Number of sites")!;
  return { db, fact_id, sites };
}

describe("D-547 a company's own value, set and taken back from the fact's panel", () => {
  it("sets TSI Canada's value, which its subjects read, and Undo takes it back to TSI's", () => {
    const { db, fact_id, sites } = setup();
    expect(sites()).toMatchObject({ fact: { value_text: "20+" }, borrowed_for: "TSI_CANADA" });

    const r = setCompanyValue(db, as("neil.ortiz"), { fact_id, company: "TSI_CANADA", value_text: "2", where: "Canada facilities list" });
    expect(r).toMatchObject({ ok: true, message: "TSI Canada now reads Number of sites as 2." });
    expect(sites().fact).toMatchObject({ value_text: "2", source: "entity:TSI_CANADA" });
    expect(companyValues(db, fact_id)).toMatchObject([{ company: "TSI_CANADA", name: "TSI Canada", value_text: "2", reason: "Canada facilities list" }]);
    // The registry, TSI's value, stays as it is.
    expect(db.select().from(S.facts_registry).all()[0].value_text).toBe("20+");

    if (!r.ok) throw new Error(r.message);
    expect(undoCompanyValue(db, as("neil.ortiz"), { batch: r.batch })).toMatchObject({ ok: true, message: "TSI Canada reads TSI's value for Number of sites again, 20+." });
    expect(companyValues(db, fact_id)).toEqual([]);
    expect(undoCompanyValue(db, as("neil.ortiz"), { batch: r.batch })).toMatchObject({ ok: false, message: "That change is undone already." });
  });

  it("changes and removes a value, each with an Undo that puts back the row it replaced", () => {
    const { db, fact_id } = setup();
    setCompanyValue(db, as("neil.ortiz"), { fact_id, company: "DEBTNEXT", value_text: "1", where: "DebtNext office list" });
    const [first] = companyValues(db, fact_id);
    const change = setCompanyValue(db, as("joana"), { fact_id, company: "DEBTNEXT", value_text: "3", where: "New lease" });
    if (!change.ok) throw new Error(change.message);
    expect(undoCompanyValue(db, as("joana"), { batch: change.batch }).ok).toBe(true);
    expect(companyValues(db, fact_id)).toEqual([first]);

    const removed = setCompanyValue(db, as("joana"), { fact_id, company: "DEBTNEXT", value_text: null, where: "" });
    expect(removed).toMatchObject({ ok: true, message: "DebtNext reads TSI's value for Number of sites again, 20+." });
    if (!removed.ok) throw new Error(removed.message);
    expect(companyValues(db, fact_id)).toEqual([]);
    expect(undoCompanyValue(db, as("joana"), { batch: removed.batch }).ok).toBe(true);
    expect(companyValues(db, fact_id)).toEqual([first]);
  });

  it("keeps a value someone changed since, and says so", () => {
    const { db, fact_id } = setup();
    const r = setCompanyValue(db, as("neil.ortiz"), { fact_id, company: "VETVANTAGE", value_text: "1", where: "VetVantage" });
    if (!r.ok) throw new Error(r.message);
    setCompanyValue(db, as("joana"), { fact_id, company: "VETVANTAGE", value_text: "4", where: "Update" });
    expect(undoCompanyValue(db, as("neil.ortiz"), { batch: r.batch })).toMatchObject({ ok: false, message: expect.stringContaining("has changed since") });
    expect(companyValues(db, fact_id)).toMatchObject([{ value_text: "4" }]);
  });

  it("refuses what it cannot do, in plain words", () => {
    const { db, fact_id } = setup();
    const set = (company: string, value_text: string | null, where = "A source") => setCompanyValue(db, as("neil.ortiz"), { fact_id, company, value_text, where });
    expect(set("UAS", "3")).toMatchObject({ ok: false, message: "Only TSI Canada, DebtNext and VetVantage keep their own values." });
    expect(set("TSI", "3")).toMatchObject({ ok: false });
    expect(set("TSI_CANADA", null)).toMatchObject({ ok: false, message: "TSI Canada has no value of its own for Number of sites." });
    expect(set("TSI_CANADA", " ")).toMatchObject({ ok: false, message: "Give the value." });
    set("TSI_CANADA", "2");
    expect(set("TSI_CANADA", "2")).toMatchObject({ ok: false, message: "Change the value or the source to save." });
    expect(set("TSI_CANADA", "2", " ")).toMatchObject({ ok: false, message: "Change the value or the source to save." });
    expect(setCompanyValue(db, as("neil.ortiz"), { fact_id: "nope", company: "TSI_CANADA", value_text: "2", where: "x" })).toMatchObject({ ok: false, message: "No registry fact with this id." });
  });

  it("reads that company's library answers again, and leaves TSI's answers alone", async () => {
    const { db, fact_id } = setup();
    const entry = (title: string, body: string, tags: string[]) =>
      db.insert(S.content_items).values({ title, content_type: "atomic_answer", content_text_or_reference: body, content_hash: contentHash(title, body), origin: "responsive_export", trust_status: "approved_trusted", line_of_business_tags: tags }).returning().get();
    // An entry that copied TSI's figure: it is linked to the fact, borrowing TSI's value.
    const canada = entry("Locations (Canada)", "TSI Canada has 20 sites.", ["ARM", "TSI_CANADA"]);
    const tsi = entry("Locations", "TSI has 20 sites.", ["ARM"]);
    await checkLibraryFacts(db, null);
    const link = (id: string) => db.select().from(S.fact_links).all().find((l) => l.content_item_id === id);
    expect(link(canada.content_item_id)).toMatchObject({ verdict: "amber" });

    const r = setCompanyValue(db, as("neil.ortiz"), { fact_id, company: "TSI_CANADA", value_text: "2", where: "Canada facilities list" });
    expect(r).toMatchObject({ ok: true, message: "TSI Canada now reads Number of sites as 2. 1 library answer was read again; 1 now disagree." });
    expect(link(canada.content_item_id)).toMatchObject({ verdict: "red" });
    expect(link(tsi.content_item_id)).toMatchObject({ verdict: "green" });
    // Undo reads it again against TSI's value, which it borrows once more.
    if (!r.ok) throw new Error(r.message);
    expect(undoCompanyValue(db, as("neil.ortiz"), { batch: r.batch }).ok).toBe(true);
    expect(link(canada.content_item_id)).toMatchObject({ verdict: "amber" });
  });

  it("names company values among what deleting the fact takes", () => {
    const { db, fact_id } = setup();
    setCompanyValue(db, as("neil.ortiz"), { fact_id, company: "TSI_CANADA", value_text: "2", where: "Canada" });
    expect(factDeletePreview(db, fact_id)?.goes).toContainEqual({ label: "value kept for one RFP, line of business or company", count: 1 });
  });
});
