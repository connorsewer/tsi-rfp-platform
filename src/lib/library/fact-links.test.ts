import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { openDb, type Db } from "@/lib/domain/db";
import { content_items, facts_registry, workflow_events } from "@/lib/domain/schema";
import type { FactRow } from "@/lib/governance/numbers";
import { contentHash } from "@/lib/retrieve/import";
import { checkLibraryFacts } from "./facts-check";
import { disagreeingAnswers, factLinkCounts, fanOutFactChanges, refreshFactLinks } from "./fact-links";

const HEADCOUNT: FactRow = { fact_id: "reg-headcount", label: "Company headcount", value_text: "4,900", value_number: 4900, unit: null, source: "registry", governance: "verified", as_of: null, note: null };
const CERTS: FactRow = { fact_id: "reg-certs", label: "Certifications", value_text: "SOC 2 Type II, ISO 27001", value_number: null, unit: null, source: "registry", governance: "verified", as_of: null, note: null };

const ANSWERS = [
  "TSI has 4,900 employees across North America.",
  "Our company employs 10,000+ employees worldwide.",
  "TSI is ISO 27001 certified and SOC 2 Type II audited.",
  "We answer calls within 30 seconds.",
];

function seed(): { db: Db; ids: string[] } {
  const db = openDb(":memory:");
  db.insert(facts_registry).values([HEADCOUNT, CERTS]).run();
  const ids = ANSWERS.map((body, i) =>
    db.insert(content_items).values({ title: `Q${i}`, content_type: "atomic_answer", content_text_or_reference: body, content_hash: contentHash(`Q${i}`, body), origin: "responsive_export" }).returning().get().content_item_id,
  );
  return { db, ids };
}

describe("fact links (D-085)", () => {
  it("links each answer to the facts it states, agreeing or not, and counts them", async () => {
    const { db } = seed();
    await checkLibraryFacts(db, null);
    const counts = factLinkCounts(db);
    // Without a judge only exact matches link: 4,900 agrees; 10,000+ matches no row by value.
    expect(counts.get("reg-headcount")).toEqual({ answers: 1, disagree: 0 });
    expect(counts.get("reg-certs")?.answers).toBe(1);
    expect(refreshFactLinks(db).changed).toBe(0);
  });

  it("reads every linked answer again when a fact changes, and flags the ones now wrong", async () => {
    const { db, ids } = seed();
    await checkLibraryFacts(db, null);
    const before = db.select().from(facts_registry).all();
    db.update(facts_registry).set({ value_text: "10,000+", value_number: 10000 }).where(eq(facts_registry.fact_id, "reg-headcount")).run();
    db.update(facts_registry).set({ value_text: "SOC 2 Type II; ISO 27001 aligned (not certified)" }).where(eq(facts_registry.fact_id, "reg-certs")).run();
    const reports = fanOutFactChanges(db, before, { actor_id: "test" });
    const head = reports.find((r) => r.label === "Company headcount")!;
    expect(head).toMatchObject({ from: "4,900", to: "10,000+", answers: 1, now_disagree: 1 });
    const certs = reports.find((r) => r.label === "Certifications")!;
    expect(certs.answers).toBe(1);
    expect(certs.now_disagree).toBe(1);

    const meta = (id: string) => db.select().from(content_items).where(eq(content_items.content_item_id, id)).get()!.metadata as { facts_check?: { flags: Array<{ verdict: string; detail: string }> }; fact_change?: { from: string } };
    expect(meta(ids[0]).facts_check?.flags.some((f) => f.verdict === "red" && f.detail.includes("10,000+"))).toBe(true);
    expect(meta(ids[0]).fact_change?.from).toBe("4,900");
    expect(meta(ids[2]).facts_check?.flags.some((f) => f.verdict === "blocked")).toBe(true);
    expect(meta(ids[3]).fact_change).toBeUndefined();
    expect(factLinkCounts(db).get("reg-headcount")).toEqual({ answers: 1, disagree: 1 });
    // "1 disagree" opens the one answer it counted, by id (design audit S1-07).
    expect(disagreeingAnswers(db).get("reg-headcount")?.map((a) => a.id)).toEqual([ids[0]]);
    expect(disagreeingAnswers(db).get("reg-certs")?.map((a) => a.id)).toEqual([ids[2]]);
    expect(db.select().from(workflow_events).where(eq(workflow_events.event_type, "library.facts_changed")).all()).toHaveLength(2);
  });

  it("does nothing when no fact changed", () => {
    const { db } = seed();
    expect(fanOutFactChanges(db, db.select().from(facts_registry).all(), { actor_id: "test" })).toEqual([]);
  });
});
