import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import { numberCheck } from "@/lib/governance/numbers";
import { checkLibraryFacts } from "@/lib/library/facts-check";
import { contentHash } from "@/lib/retrieve/import";
import { rawClient } from "@/lib/retrieve/fts";
import { placeFact, touchedFacts } from "./fact-home";
import { decideProposed, propose } from "@/lib/changes/proposed";
import { eq } from "drizzle-orm";
import { factEdits } from "./edits";
import { factsFor, subjectOfEntry, subjectOfRfp } from "./resolve";
import { addFact, changeFactValue } from "./stewardship";

/** No judge: the number check matches by value alone, which is all these cases need. */
const noJudge = { judge: async () => { throw new Error("No judge in this test."); } } as unknown as AiGateway;

function setup() {
  const db = openDb(":memory:");
  const owner = db.insert(S.people).values({ name: "Patty Peterson" }).returning().get();
  const fact_id = addFact(db, { label: "Number of sites", value_text: "20+", unit: "sites", where: "Facilities list, 2026", owner_id: owner.person_id, actor_id: owner.person_id }).fact_id!;
  const value = (scope: "line_of_business" | "entity", scope_id: string, value_text: string, value_number: number) =>
    db.insert(S.fact_values).values({ fact_id, scope, scope_id, value_text, value_number, set_by: owner.person_id }).run();
  value("line_of_business", "ARM", "12", 12);
  value("entity", "TSI_CANADA", "2", 2);
  const entry = (title: string, body: string, tags: string[]) =>
    db.insert(S.content_items).values({ title, content_type: "atomic_answer", content_text_or_reference: body, content_hash: contentHash(title, body), origin: "responsive_export", trust_status: "approved_trusted", line_of_business_tags: tags }).returning().get();
  const canadaBid = db.insert(S.rfp_opportunities).values({ rfp_name: "Ontario Health", issuer_name: "Ontario Health", line_of_business: "ARM", entity: "TSI_CANADA" }).returning().get();
  const tsiBid = db.insert(S.rfp_opportunities).values({ rfp_name: "WR Berkley", issuer_name: "WR Berkley", line_of_business: "ARM", entity: "TSI" }).returning().get();
  return { db, owner, fact_id, entry, canadaBid, tsiBid };
}

describe("D-547 day one: a fact has a value for each TSI company", () => {
  it("reads a TSI Canada bid on ARM against the TSI Canada value, not the ARM one", async () => {
    const { db, canadaBid, tsiBid } = setup();
    const canada = subjectOfRfp(db, canadaBid.rfp_id);
    const right = await numberCheck(db, noJudge, "TSI Canada has 2 sites.", "t", canada);
    expect(right.flags).toMatchObject([{ verdict: "green", detail: expect.stringContaining("the TSI Canada value") }]);
    const wrong = await numberCheck(db, noJudge, "TSI Canada has 20 sites.", "t", canada);
    expect(wrong.flags).toMatchObject([{ verdict: "red", detail: expect.stringContaining("the TSI Canada value") }]);
    // TSI's own ARM bid still reads the ARM value.
    const arm = await numberCheck(db, noJudge, "TSI has 12 sites.", "t", subjectOfRfp(db, tsiBid.rfp_id));
    expect(arm.flags).toMatchObject([{ verdict: "green", detail: expect.stringContaining("the ARM value") }]);
  });

  it("reads a TSI Canada entry against the TSI Canada value, and a TSI value change proposes nothing for it", async () => {
    const { db, owner, fact_id, entry } = setup();
    const canada = entry("Locations (Canada)", "We have 2 sites in Canada.", ["ARM", "TSI_CANADA"]);
    const tsi = entry("Locations", "TSI has 20 sites.", ["ARM"]);
    expect(subjectOfEntry(canada.line_of_business_tags)).toMatchObject({ company: "TSI_CANADA" });
    expect(subjectOfEntry(tsi.line_of_business_tags)).toMatchObject({ company: null });

    await checkLibraryFacts(db, null);
    const links = db.select().from(S.fact_links).all();
    expect(links.find((l) => l.content_item_id === canada.content_item_id)).toMatchObject({ fact_id, verdict: "green" });
    expect(links.find((l) => l.content_item_id === tsi.content_item_id)).toMatchObject({ fact_id, verdict: "green" });

    expect(changeFactValue(db, { fact_id, value_text: "25+", where: "Facilities list, Nov 2026", actor_id: owner.person_id })).toMatchObject({ ok: true });
    const edits = factEdits(db).flatMap((g) => g.edits);
    expect(edits.map((e) => e.content_item_id)).toEqual([tsi.content_item_id]);
    expect(edits[0]).toMatchObject({ to: "25+ sites" });
    // The TSI Canada entry still agrees with its own value.
    const canadaLink = db.select().from(S.fact_links).all().find((l) => l.content_item_id === canada.content_item_id);
    expect(canadaLink).toMatchObject({ verdict: "green" });
  });

  it("reads TSI's value for a company with no value of its own, and says so without a red", async () => {
    const { db } = setup();
    const debtnext = { rfp_id: null, company: "DEBTNEXT" as const, line: null };
    const sites = factsFor(db, debtnext).find((c) => c.label === "Number of sites")!;
    expect(sites).toMatchObject({ fact: { value_text: "20+" }, borrowed_for: "DEBTNEXT" });
    const read = await numberCheck(db, noJudge, "DebtNext has 20 sites.", "t", debtnext);
    expect(read.flags).toMatchObject([{ verdict: "amber", detail: expect.stringContaining("No DebtNext value yet") }]);
  });

  it("keeps a figure from a TSI Canada answer for TSI Canada, never as TSI's ARM value or TSI's own", () => {
    const { db, fact_id, canadaBid } = setup();
    const q = db.insert(S.requirements).values({ rfp_id: canadaBid.rfp_id, ordinal: 0, requirement_text: "How many sites?", normalized_requirement: "Sites", category: "other", source_label: "1.2" }).returning().get();
    const base = "TSI Canada has 2 sites.";
    db.insert(S.response_items).values({ rfp_id: canadaBid.rfp_id, requirement_id: q.requirement_id, version: 1, response_text: base }).run();
    const batch = propose(db, {
      rfp_id: canadaBid.rfp_id,
      source: "word",
      actor_id: "neil.ortiz",
      proposals: [{ target_type: "response_item", target_id: q.requirement_id, base_version: 1, base_text: base, current_version: 1, proposed_text: base.replace("2 sites", "3 sites"), reason: "New office", authors: ["neil.ortiz"] }],
    });
    const change_id = db.select().from(S.proposed_changes).where(eq(S.proposed_changes.batch_id, batch)).get()!.proposed_change_id;
    expect(decideProposed(db, { change_id, decision: "accepted", actor_id: "neil.ortiz", rfp_id: canadaBid.rfp_id })).toMatchObject({ ok: true });

    expect(touchedFacts(db, change_id)).toMatchObject([{ fact_id, was: "2", scoped_for: "TSI Canada", update: "none" }]);
    expect(placeFact(db, { change_id, fact_id, home: "update", actor_id: "neil.ortiz" })).toMatchObject({ ok: false, message: expect.stringContaining("TSI's own value stays as it is") });
    expect(placeFact(db, { change_id, fact_id, home: "scoped", actor_id: "neil.ortiz" })).toMatchObject({ ok: true, message: expect.stringContaining("Every TSI Canada RFP and entry now reads") });
    const values = db.select().from(S.fact_values).all();
    expect(values.find((v) => v.scope === "entity")).toMatchObject({ scope_id: "TSI_CANADA", value_text: "3" });
    expect(values.find((v) => v.scope === "line_of_business")).toMatchObject({ scope_id: "ARM", value_text: "12" });
    expect(db.select().from(S.facts_registry).all()[0].value_text).toBe("20+");
  });

  it("moves values kept for the TSI Canada, DebtNext and VetVantage lines to those companies, and leaves UAS and ARM alone (migration 0107)", () => {
    const db = openDb(":memory:");
    db.insert(S.facts_registry).values({ fact_id: "sites", label: "Number of sites", value_text: "20+", value_number: 20, source: "registry", governance: "verified" }).run();
    for (const scope_id of ["TSI_CANADA", "DEBTNEXT", "VETVANTAGE", "LOAN_SERVICING", "ARM"])
      db.insert(S.fact_values).values({ fact_id: "sites", scope: "line_of_business", scope_id, value_text: "1", value_number: 1, set_by: "t" }).run();
    const sql = readFileSync("drizzle/0107_fact_company_values.sql", "utf8");
    rawClient(db).exec(sql);
    rawClient(db).exec(sql);
    const rows = db.select().from(S.fact_values).all().map((v) => `${v.scope}:${v.scope_id}`).sort();
    expect(rows).toEqual(["entity:DEBTNEXT", "entity:TSI_CANADA", "entity:VETVANTAGE", "line_of_business:ARM", "line_of_business:LOAN_SERVICING"]);
  });
});
