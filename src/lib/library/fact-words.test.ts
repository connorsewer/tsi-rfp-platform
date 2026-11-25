import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import { openDb, type Db } from "@/lib/domain/db";
import { content_items, facts_registry } from "@/lib/domain/schema";
import { effectiveFacts, type FactRow } from "@/lib/governance/numbers";
import { contentHash } from "@/lib/retrieve/import";
import { factLinkCounts } from "./fact-links";
import { namesFact, ownWords } from "./fact-words";
import { checkLibraryFacts, FACTS_CHECK_RULES, textHash, type FactsCheckMark } from "./facts-check";
import { bringReadsUpToRules } from "./facts-refilter";

// D-551. A figure states only a fact its words name, and a disagreement counts only when the answer shows it.
const fact = (fact_id: string, label: string, value_text: string, value_number: number, unit: string | null = null): FactRow => ({ fact_id, label, value_text, value_number, unit, source: "registry", governance: "verified", as_of: null, note: null });
const FACTS = [
  fact("clearlake-debt", "Clearlake debt reduction", "91% (~$460M)", 91, "percent"),
  fact("clearlake-acq", "Clearlake acquisitions", "8+ since 2018", 8),
  fact("pulse-overturn", "PULSE denial overturn", "70%", 70, "percent"),
  fact("epic", "Epic penetration (healthcare clients)", "60%", 60, "percent"),
  fact("headcount", "Company headcount", "10,000+", 10000),
];

function seed(): Db {
  const db = openDb(":memory:");
  db.insert(facts_registry).values(FACTS).run();
  return db;
}
const add = (db: Db, body: string) =>
  db.insert(content_items).values({ title: body, content_type: "atomic_answer", content_text_or_reference: body, content_hash: contentHash(body, body), origin: "responsive_export" }).returning().get().content_item_id;
const markOf = (db: Db, id: string) => (db.select().from(content_items).where(eq(content_items.content_item_id, id)).get()!.metadata as { facts_check: FactsCheckMark }).facts_check;

/** A fact checker that always picks one label, sure or not. */
const picks = (label: string, probability = 0.99): Pick<AiGateway, "judge"> => ({
  judge: (async () => ({ answers: [{ id: "fact", kind: "choice", choice: label, probabilities: { [label]: probability }, confidence: 0.99 }], usage: { input_tokens: 1, output_tokens: 1, cost_usd: 0 }, calibrated: true })) as unknown as AiGateway["judge"],
});

describe("a fact's own words (D-551)", () => {
  it("are its label's words and synonyms, less a unit many facts share", () => {
    const own = ownWords(effectiveFacts(FACTS));
    expect(own.get("clearlake debt reduction")).toEqual(["clearlake"]);
    expect(own.get("pulse denial overturn")).toEqual(["pulse", "overturn"]);
    expect(own.get("clearlake acquisitions")).toEqual(["clearlake", "acquisition"]);
    expect(own.get("company headcount")).toContain("staff");
    for (const words of own.values()) expect(words).not.toContain("percent");
  });

  it("a percentage in a sentence that does not name Clearlake is not linked to it, flag or count", async () => {
    const db = seed();
    const id = add(db, "Our PULSE team recovered 85 percent of the balances we worked.");
    await checkLibraryFacts(db, picks("Clearlake debt reduction"));
    expect(markOf(db, id).flags).toEqual([]);
    expect(factLinkCounts(db).get("clearlake-debt")).toBeUndefined();
  });

  it("a sentence that names the fact still links, and a sure red still counts", async () => {
    const db = seed();
    const id = add(db, "Clearlake reduced the company debt by 85 percent.");
    await checkLibraryFacts(db, picks("Clearlake debt reduction"));
    expect(markOf(db, id).flags).toMatchObject([{ verdict: "red", fact_id: "clearlake-debt" }]);
    expect(factLinkCounts(db).get("clearlake-debt")).toEqual({ answers: 1, disagree: 1 });
  });

  it("a word names its fact in another form: overturned, acquisition, site", () => {
    const own = ownWords(effectiveFacts([...FACTS, fact("sites", "Operational scale — sites", "20", 20, "sites")]));
    expect(namesFact("Appeals overturned 70% of the denials we worked.", own.get("pulse denial overturn"))).toBe(true);
    expect(namesFact("Our 8th acquisition closed in 2024.", own.get("clearlake acquisitions"))).toBe(true);
    expect(namesFact("Each site has 20 desks.", own.get("operational scale — sites"))).toBe(true);
    expect(namesFact("We recovered 85% of balances.", own.get("clearlake debt reduction"))).toBe(false);
  });

  it("a headcount sentence that says workforce and people, not headcount, still links", async () => {
    const db = seed();
    // "people" alone does not send a sentence to the fact checker (too common); it does name headcount once matched.
    add(db, "Our workforce of more than 10,000 people serves every client.");
    await checkLibraryFacts(db, picks("Company headcount"));
    expect(factLinkCounts(db).get("headcount")).toEqual({ answers: 1, disagree: 0 });
  });

  it("a red the fact checker was not sure of is not shown, and so not counted", async () => {
    const db = seed();
    const id = add(db, "Clearlake reduced the company debt by 85 percent.");
    await checkLibraryFacts(db, picks("Clearlake debt reduction", 0.5));
    expect(markOf(db, id).flags).toEqual([]);
    expect(factLinkCounts(db).get("clearlake-debt")).toBeUndefined();
  });

  it("at start-up, a stored read from older rules loses its false link and flag, with no fact checker call", async () => {
    const db = seed();
    const body = "Our PULSE team recovered 85 percent of the balances we worked.";
    const id = add(db, body);
    const claim = "PULSE team recovered 85 percent of the balances";
    const red = { kind: "number_check" as const, verdict: "red" as const, fact_id: "clearlake-debt", claim_text: claim, detail: '"85 percent" is not what the registry says for Clearlake debt reduction: registry says 91% (~$460M) (registry).', probability: 0.99 };
    const stale: FactsCheckMark = { text_hash: textHash(body), at: "", flags: [red], unregistered: 0, rules: 3, links: [{ fact_id: "clearlake-debt", mention: "85 percent", claim_text: claim, verdict: "red" }] };
    db.update(content_items).set({ metadata: { facts_check: stale } }).where(eq(content_items.content_item_id, id)).run();
    const { writeLinks } = await import("./fact-links");
    writeLinks(db, id, db.select().from(content_items).where(eq(content_items.content_item_id, id)).get()!.content_hash, stale.links!);
    expect(factLinkCounts(db).get("clearlake-debt")).toEqual({ answers: 1, disagree: 1 });

    expect(bringReadsUpToRules(db)).toEqual({ refiltered: 1 });
    expect(markOf(db, id)).toMatchObject({ flags: [], links: [], rules: FACTS_CHECK_RULES });
    expect(factLinkCounts(db).get("clearlake-debt")).toBeUndefined();
    // Once up to the rules, it is left alone.
    expect(bringReadsUpToRules(db)).toEqual({ refiltered: 0 });
  });
});
