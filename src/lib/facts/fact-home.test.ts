import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { decideProposed, propose } from "@/lib/changes/proposed";
import { extractNumbers, flagFor } from "@/lib/governance/numbers";
import { factsFor, subjectOfRfp } from "@/lib/facts/resolve";
import { mintCard, press } from "@/lib/actions/cards";
import { runAction, type ActionDef } from "@/lib/actions/define";
import { FACT_HOME_ACTIONS, factValues, openFactRequests, placeFact, placeFactPreview, removeFactValue, removeValuePreview, touchedFacts, valueWords } from "./fact-home";
import { addFact, changeFactValue } from "./stewardship";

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
  const valueFor = (rfp_id: string | null) => factsFor(db, subjectOfRfp(db, rfp_id)).find((c) => c.fact.fact_id === fact_id)!.fact.value_text;
  const registry = () => db.select().from(S.facts_registry).where(eq(S.facts_registry.fact_id, fact_id)).get()!.value_text;
  return { db, steward, fact_id, wr, rfp, change_id, valueFor, registry };
}



describe("where an answer's new figure holds", () => {
  it("refuses to take back an RFP's value once the RFP is closed, and still takes back a line of business's", async () => {
    const { db, fact_id, wr, change_id } = setup();
    expect(placeFact(db, { change_id, fact_id, home: "keep", actor_id: NEIL })).toMatchObject({ ok: true });
    const principal = { person_id: NEIL, actor_id: NEIL, role: "writer" as const, via: "button" as const, correlation_id: "t-1" };
    db.update(S.rfp_opportunities).set({ lifecycle_state: "lost_closed" }).where(eq(S.rfp_opportunities.rfp_id, wr.rfp_id)).run();
    expect(await runAction(FACT_HOME_ACTIONS.fact_value_remove, principal, { fact_id, scope: "rfp", scope_id: wr.rfp_id }, { db })).toMatchObject({ ok: false, code: "rfp_closed" });
    expect(factValues(db, wr.rfp_id)).toHaveLength(1);
    db.update(S.rfp_opportunities).set({ lifecycle_state: "drafting" }).where(eq(S.rfp_opportunities.rfp_id, wr.rfp_id)).run();
    expect(await runAction(FACT_HOME_ACTIONS.fact_value_remove, principal, { fact_id, scope: "rfp", scope_id: wr.rfp_id }, { db })).toMatchObject({ ok: true });
    expect(factValues(db, wr.rfp_id)).toHaveLength(0);
  });

  it("names the fact the changed figure states, and that anyone who edits updates it (D-536)", () => {
    const { db, fact_id, change_id } = setup();
    expect(touchedFacts(db, change_id)).toEqual([{ fact_id, label: "Company headcount", was: "4,900", now: "5,200", scoped_for: "ARM", update: "direct", steward_name: "Patty Peterson" }]);
  });

  it("keeps the figure for this RFP alone", () => {
    const { db, fact_id, wr, rfp, change_id, valueFor, registry } = setup();
    expect(placeFact(db, { change_id, fact_id, home: "keep", actor_id: NEIL })).toMatchObject({ ok: true });
    expect(valueFor(wr.rfp_id)).toBe("5,200");
    const [said] = extractNumbers("TSI employs 5,200 employees.");
    expect(flagFor(said, factsFor(db, subjectOfRfp(db, wr.rfp_id)).find((c) => c.fact.fact_id === fact_id)!)).toMatchObject({ verdict: "green", detail: expect.stringContaining("kept for this RFP") });
    expect(valueFor(rfp("ARM", "Other ARM RFP").rfp_id)).toBe("4,900");
    expect(registry()).toBe("4,900");
    expect(factValues(db, wr.rfp_id)).toMatchObject([{ scope: "rfp", where: "WR Berkley RFP", value_text: "5,200", registry: "4,900" }]);
  });

  it("scopes the figure to the RFP's line of business, which an RFP's own value still outranks", () => {
    const { db, fact_id, wr, rfp, change_id, valueFor } = setup();
    expect(placeFact(db, { change_id, fact_id, home: "scoped", actor_id: NEIL })).toMatchObject({ ok: true });
    expect(valueFor(rfp("ARM", "Other ARM RFP").rfp_id)).toBe("5,200");
    expect(valueFor(rfp("HCRCM", "A hospital RFP").rfp_id)).toBe("4,900");
    expect(valueFor(null)).toBe("4,900");
    expect(placeFact(db, { change_id, fact_id, home: "keep", actor_id: NEIL }).ok).toBe(true);
    expect(valueFor(wr.rfp_id)).toBe("5,200");
    // D-536: any writer takes a line of business's value back, not only the fact's steward.
    expect(removeFactValue(db, { fact_id, scope: "line_of_business", scope_id: "ARM", actor_id: NEIL }).ok).toBe(true);
    expect(valueFor(rfp("ARM", "A third ARM RFP").rfp_id)).toBe("4,900");
  });

  it("updates the registry for any writer, not only the steward (D-536), and asks nobody", () => {
    const { db, fact_id, change_id, registry } = setup();
    expect(placeFact(db, { change_id, fact_id, home: "update", actor_id: NEIL })).toMatchObject({ ok: true, message: "Company headcount: Changed to 5,200." });
    expect(registry()).toBe("5,200");
    expect(openFactRequests(db)).toEqual([]);
  });

  it("leaves the unit word out of the value when the fact keeps it apart", () => {
    const [m] = extractNumbers("We have 5,200 employees today.");
    expect(valueWords(m, "employees")).toBe("5,200");
    expect(valueWords(m, null)).toBe("5,200 employees");
  });
});

// Each act's card says what pressing does, and refuses what the act would refuse for this person.
describe("a card for a fact's new home", () => {
  const says = (p: ReturnType<typeof placeFactPreview>) => ("says" in p ? p.says : `refused: ${p.message}`);

  it("says where the figure would hold", () => {
    const { db, fact_id, wr, change_id } = setup();
    const on = { rfp_id: wr.rfp_id, change_id, fact_id };
    expect(says(placeFactPreview(db, { ...on, home: "keep" }))).toBe("Keep 5,200 for Company headcount on this RFP, while the registry still says 4,900");
    expect(says(placeFactPreview(db, { ...on, home: "scoped" }))).toBe("Read Company headcount as 5,200 on every ARM RFP");
    expect(says(placeFactPreview(db, { ...on, home: "update" }))).toBe("Change Company headcount from 4,900 to 5,200 in the registry, for every RFP");
    expect(says(placeFactPreview(db, { ...on, rfp_id: "another-rfp", home: "keep" }))).toBe("refused: That change is not accepted on an answer on this RFP, so it has no figure to place.");
  });

  it("says what taking back a kept value leaves, for an RFP's value and a line of business's alike", () => {
    const { db, fact_id, wr, change_id } = setup();
    placeFact(db, { change_id, fact_id, home: "keep", actor_id: NEIL });
    placeFact(db, { change_id, fact_id, home: "scoped", actor_id: NEIL });
    expect(removeValuePreview(db, { fact_id, scope: "rfp", scope_id: wr.rfp_id })).toMatchObject({ says: "Take back 5,200 for Company headcount on WR Berkley RFP, so it reads the registry's 4,900 again" });
    expect(removeValuePreview(db, { fact_id, scope: "line_of_business", scope_id: "ARM" })).toMatchObject({ says: expect.stringContaining("every ARM RFP") });
    expect(removeValuePreview(db, { fact_id, scope: "rfp", scope_id: "another-rfp" })).toMatchObject({ message: "That value was already taken back." });
  });

  it("moves on at the press when the registry's value changed after the card was drawn", async () => {
    vi.stubEnv("ASK", "on");
    vi.stubEnv("CSP", "enforce");
    vi.stubEnv("ASK_ACTS", "on");
    try {
      const { db, steward, fact_id, wr, change_id, registry } = setup();
      const asker = { person_id: NEIL, actor_id: NEIL, role: "writer" as const, via: "ask" as const, correlation_id: "turn-1", turn_id: "turn-1" };
      const card = await mintCard(db, FACT_HOME_ACTIONS.fact_place_change as unknown as ActionDef, asker, { rfp_id: wr.rfp_id, change_id, fact_id, home: "keep" });
      if (!card.ok) throw new Error(card.message);
      changeFactValue(db, { fact_id, value_text: "5,000", where: "HR, 2026", actor_id: steward.person_id });
      expect(await press(db, asker, { card_id: card.card_id, decision: "accepted" })).toMatchObject({ ok: false, code: "moved_on" });
      expect(factValues(db, wr.rfp_id)).toEqual([]);
      expect(registry()).toBe("5,000");
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
