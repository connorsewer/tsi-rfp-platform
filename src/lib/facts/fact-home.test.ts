import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { decideProposed, propose } from "@/lib/changes/proposed";
import { extractNumbers, factsForRfp, flagFor } from "@/lib/governance/numbers";
import { runAction } from "@/lib/actions/define";
import { FACT_HOME_ACTIONS, decideFactRequest, factValues, openFactRequests, placeFact, removeFactValue, touchedFacts, valueWords } from "./fact-home";
import { addFact } from "./stewardship";

const NEIL = "neil.ortiz";

function setup() {
  const db = openDb(":memory:");
  const steward = db.insert(S.people).values({ name: "Patty Peterson" }).returning().get();
  const fact_id = addFact(db, { label: "Company headcount", value_text: "4,900", unit: "employees", where: "HR, 2025", owner_id: steward.person_id, actor_id: steward.person_id }).fact_id!;
  const rfp = (lob: "ARM" | "HCRCM", name = "WR Berkley RFP") => db.insert(S.rfp_opportunities).values({ rfp_name: name, issuer_name: name, line_of_business: lob }).returning().get();
  const wr = rfp("ARM");
  const q = db.insert(S.requirements).values({ rfp_id: wr.rfp_id, ordinal: 0, requirement_text: "How many people work at TSI?", normalized_requirement: "Headcount", category: "other", source_label: "2.4" }).returning().get();
  const base = "TSI employs 4,900 employees across North America.";
  db.insert(S.response_items).values({ rfp_id: wr.rfp_id, requirement_id: q.requirement_id, version: 1, response_text: base }).run();
  const batch = propose(db, {
    rfp_id: wr.rfp_id,
    source: "word",
    actor_id: NEIL,
    proposals: [{ target_type: "response_item", target_id: q.requirement_id, base_version: 1, base_text: base, current_version: 1, proposed_text: base.replace("4,900", "5,200"), reason: "New HR figure", authors: [NEIL] }],
  });
  const change_id = db.select().from(S.proposed_changes).where(eq(S.proposed_changes.batch_id, batch)).get()!.proposed_change_id;
  expect(decideProposed(db, { change_id, decision: "accepted", actor_id: NEIL, rfp_id: wr.rfp_id })).toMatchObject({ ok: true });
  const valueFor = (rfp_id: string | null) => factsForRfp(db, rfp_id).find((c) => c.fact.fact_id === fact_id)!.fact.value_text;
  const registry = () => db.select().from(S.facts_registry).where(eq(S.facts_registry.fact_id, fact_id)).get()!.value_text;
  return { db, steward, fact_id, wr, rfp, change_id, valueFor, registry };
}

const writer = { ids: [NEIL], role: "writer" as const };

describe("where an answer's new figure holds", () => {
  it("refuses to take back an RFP's value once the RFP is closed, and still takes back a line of business's", async () => {
    const { db, fact_id, wr, change_id } = setup();
    expect(placeFact(db, { change_id, fact_id, home: "keep", actor_id: NEIL, ...writer })).toMatchObject({ ok: true });
    const principal = { person_id: NEIL, actor_id: NEIL, role: "writer" as const, via: "button" as const, correlation_id: "t-1" };
    db.update(S.rfp_opportunities).set({ lifecycle_state: "lost_closed" }).where(eq(S.rfp_opportunities.rfp_id, wr.rfp_id)).run();
    expect(await runAction(FACT_HOME_ACTIONS.fact_value_remove, principal, { fact_id, scope: "rfp", scope_id: wr.rfp_id }, { db })).toMatchObject({ ok: false, code: "rfp_closed" });
    expect(factValues(db, wr.rfp_id)).toHaveLength(1);
    db.update(S.rfp_opportunities).set({ lifecycle_state: "drafting" }).where(eq(S.rfp_opportunities.rfp_id, wr.rfp_id)).run();
    expect(await runAction(FACT_HOME_ACTIONS.fact_value_remove, principal, { fact_id, scope: "rfp", scope_id: wr.rfp_id }, { db })).toMatchObject({ ok: true });
    expect(factValues(db, wr.rfp_id)).toHaveLength(0);
  });

  it("names the fact the changed figure states, and who can update it", () => {
    const { db, steward, fact_id, change_id } = setup();
    expect(touchedFacts(db, change_id, writer)).toEqual([{ fact_id, label: "Company headcount", was: "4,900", now: "5,200", line_of_business: "ARM", update: "request", steward_name: "Patty Peterson" }]);
    expect(touchedFacts(db, change_id, { ids: [steward.person_id], role: "writer" })[0].update).toBe("direct");
  });

  it("keeps the figure for this RFP alone", () => {
    const { db, fact_id, wr, rfp, change_id, valueFor, registry } = setup();
    expect(placeFact(db, { change_id, fact_id, home: "keep", actor_id: NEIL, ...writer })).toMatchObject({ ok: true });
    expect(valueFor(wr.rfp_id)).toBe("5,200");
    const [said] = extractNumbers("TSI employs 5,200 employees.");
    expect(flagFor(said, factsForRfp(db, wr.rfp_id).find((c) => c.fact.fact_id === fact_id)!)).toMatchObject({ verdict: "green", detail: expect.stringContaining("kept for this RFP") });
    expect(valueFor(rfp("ARM", "Other ARM RFP").rfp_id)).toBe("4,900");
    expect(registry()).toBe("4,900");
    expect(factValues(db, wr.rfp_id)).toMatchObject([{ scope: "rfp", where: "WR Berkley RFP", value_text: "5,200", registry: "4,900" }]);
  });

  it("scopes the figure to the RFP's line of business, which an RFP's own value still outranks", () => {
    const { db, fact_id, wr, rfp, change_id, valueFor } = setup();
    expect(placeFact(db, { change_id, fact_id, home: "scoped", actor_id: NEIL, ...writer })).toMatchObject({ ok: true });
    expect(valueFor(rfp("ARM", "Other ARM RFP").rfp_id)).toBe("5,200");
    expect(valueFor(rfp("HCRCM", "A hospital RFP").rfp_id)).toBe("4,900");
    expect(valueFor(null)).toBe("4,900");
    expect(removeFactValue(db, { fact_id, scope: "line_of_business", scope_id: "ARM", actor_id: NEIL, ...writer }).ok).toBe(false);
    expect(placeFact(db, { change_id, fact_id, home: "keep", actor_id: NEIL, ...writer }).ok).toBe(true);
    expect(valueFor(wr.rfp_id)).toBe("5,200");
  });

  it("sends a non-steward's update to the steward, who applies it", () => {
    const { db, steward, fact_id, change_id, registry } = setup();
    expect(placeFact(db, { change_id, fact_id, home: "update", actor_id: NEIL, ...writer })).toMatchObject({ ok: true, message: expect.stringContaining("Sent to Patty Peterson") });
    expect(registry()).toBe("4,900");
    const [req] = openFactRequests(db);
    expect(req).toMatchObject({ label: "Company headcount", value_text: "4,900", asked: "5,200", kb: false });
    expect(decideFactRequest(db, { request_id: req.request_id, decision: "apply", actor_id: NEIL, ...writer }).ok).toBe(false);
    expect(decideFactRequest(db, { request_id: req.request_id, decision: "apply", actor_id: steward.person_id, ids: [steward.person_id], role: "writer" }).ok).toBe(true);
    expect(registry()).toBe("5,200");
    expect(openFactRequests(db)).toEqual([]);
  });

  it("lets the steward update the registry directly", () => {
    const { db, steward, fact_id, change_id, registry } = setup();
    expect(placeFact(db, { change_id, fact_id, home: "update", actor_id: steward.person_id, ids: [steward.person_id], role: "writer" }).ok).toBe(true);
    expect(registry()).toBe("5,200");
  });

  it("leaves the unit word out of the value when the fact keeps it apart", () => {
    const [m] = extractNumbers("We have 5,200 employees today.");
    expect(valueWords(m, "employees")).toBe("5,200");
    expect(valueWords(m, null)).toBe("5,200 employees");
  });
});
