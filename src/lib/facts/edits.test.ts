import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import { content_items, fact_links, facts_registry, rfp_opportunities } from "@/lib/domain/schema";
import { contentHash } from "@/lib/retrieve/import";
import { applyFactEdit, decideFactEdits, factEditParts, factEdits, knownClients, replacementFor, statesSameThing } from "./edits";

function seed() {
  const db = openDb(":memory:");
  db.insert(facts_registry).values({ fact_id: "hc", label: "Employees", value_text: "4,900", value_number: 4900, unit: "employees", source: "registry", governance: "verified" }).run();
  db.insert(facts_registry).values({ fact_id: "hc-d1", label: "Employees", value_text: "10,000+", value_number: 10000, unit: "employees", source: "demo_overlay", governance: "verified" }).run();
  const add = (title: string, body: string, mention: string, trust_status: "approved_trusted" | "review_needed" | "archived" = "approved_trusted") => {
    const row = db.insert(content_items).values({ title, content_type: "atomic_answer", content_text_or_reference: body, content_hash: contentHash(title, body), origin: "responsive_export", trust_status }).returning().get();
    db.insert(fact_links).values({ content_item_id: row.content_item_id, fact_id: "hc", mention, claim_text: body, verdict: "red", content_hash: row.content_hash }).run();
    return row;
  };
  return { db, add };
}

describe("a fact change proposes the edits (D-123)", () => {
  it("swaps the figure for the registry's value, keeping the answer's unit word and hedge", () => {
    expect(replacementFor("4,900 employees", "10,000+")).toBe("10,000+ employees");
    expect(replacementFor("about 4,900", "5,200")).toBe("about 5,200");
    expect(replacementFor("about 4,900", "10,000+")).toBe("10,000+");
    expect(replacementFor("99.5%", "99.9%")).toBe("99.9%");
    expect(replacementFor("$400M", "~$454M")).toBe("~$454M");
    // Not a single figure, or a different unit: no edit, the flag stays for a person.
    expect(replacementFor("$25B", "$25.7B primary / $19.7B lower bound")).toBeNull();
    expect(replacementFor("20%", "20 sites")).toBeNull();
    expect(factEditParts("We have 4,900 employees today.", "4,900 employees", "10,000+ employees")).toEqual([
      { kind: "same", text: "We have " },
      { kind: "del", text: "4,900 employees " },
      { kind: "add", text: "10,000+ employees" },
      { kind: "same", text: " today." },
    ]);
    expect(applyFactEdit("We have 4,900 employees; 14,900 calls a day.", "4,900 employees", "10,000+ employees")).toBe("We have 10,000+ employees; 14,900 calls a day.");
  });

  it("groups the answers that state a fact differently, and updates them without raising trust", () => {
    const { db, add } = seed();
    const a = add("Headcount", "TSI has 4,900 employees in the US.", "4,900 employees");
    add("Company overview", "About 4,900 employees serve clients.", "4,900 employees", "review_needed");
    add("Old", "4,900 employees.", "4,900 employees", "archived");

    const [g, ...rest] = factEdits(db);
    expect(rest).toEqual([]);
    // Links on the superseded row are read against the value that won.
    expect(g).toMatchObject({ label: "Employees", value_text: "10,000+", stated: ["4,900 employees"] });
    expect(g.edits.map((e) => e.title)).toEqual(["Company overview", "Headcount"]);

    const r = decideFactEdits(db, { ids: g.edits.map((e) => e.id), decision: { as: "accept" }, actor_id: "nikki.parker" });
    expect(r).toMatchObject({ ok: true, message: "Updated 2 answers. 1 goes back to To review.", demoted: true });
    const row = db.select().from(content_items).where(eq(content_items.content_item_id, a.content_item_id)).get()!;
    expect(row.content_text_or_reference).toBe("TSI has 10,000+ employees in the US.");
    expect(row.trust_status).toBe("review_needed");
    // The words changed, so the old link no longer reads as current: nothing left to propose.
    expect(factEdits(db)).toEqual([]);
  });

  it("a dismissed edit stays dismissed until the value or the words change", () => {
    const { db, add } = seed();
    add("Headcount", "TSI has 4,900 employees.", "4,900 employees");
    const [g] = factEdits(db);
    expect(decideFactEdits(db, { ids: [g.edits[0].id], decision: { as: "dismiss", note: "Client figure" }, actor_id: "nikki.parker" }).ok).toBe(true);
    expect(factEdits(db)).toEqual([]);
    db.update(facts_registry).set({ value_text: "11,000+" }).where(eq(facts_registry.fact_id, "hc-d1")).run();
    expect(factEdits(db)[0].edits[0].to).toBe("11,000+ employees");
  });

  it("offers no edit for a figure about a narrower part of TSI, a bare number, or a bracketed figure after a spelled one (D-389)", () => {
    const sites = { label: "Operational scale — sites", value_text: "20+ sites" };
    expect(replacementFor("16", "20+ sites")).toBeNull();
    expect(replacementFor("3 locations", "20+ sites")).toBeNull();
    expect(replacementFor("3 sites", "20+ sites")).toBe("20+ sites");
    const canada = "Headquartered in Toronto, Ontario, TSI Canada has two (16) branch locations that are located below.";
    expect(statesSameThing(canada, "Can you collect across locations?", "16", sites)).toBe(false);
    expect(statesSameThing("Our Canadian team works from 3 sites.", "Locations", "3 sites", sites)).toBe(false);
    expect(statesSameThing("We work from 3 sites.", "TSI Canada locations", "3 sites", sites)).toBe(false);
    expect(statesSameThing("We have two (3 sites) in the region.", "Locations", "3 sites", sites)).toBe(false);
    expect(statesSameThing("We list 16 sites (sixteen) here.", "Locations", "16 sites", sites)).toBe(false);
    expect(statesSameThing("TSI operates 16 sites in the US. TSI Canada adds 16 sites in Ontario.", "Locations", "16 sites", sites)).toBe(false);
    expect(statesSameThing("TSI operates 16 sites in the US. All 16 sites are staffed.", "Locations", "16 sites", sites)).toBe(true);
    expect(statesSameThing("TSI works from 3 sites across the country.", "Locations", "3 sites", sites)).toBe(true);
    expect(statesSameThing("TSI Canada works from 3 sites.", "Locations", "3 sites", { label: "TSI Canada sites", value_text: "3 sites" })).toBe(true);
  });

  it("offers no edit for a figure in a sentence that names a client Signet knows (D-396)", () => {
    const sites = { label: "Operational scale — sites", value_text: "20+ sites" };
    const db = openDb(":memory:");
    expect(knownClients(db)).toBeNull();
    db.insert(rfp_opportunities).values({ rfp_name: "Denver Health ARM", issuer_name: "Denver Health and Hospital Authority", client_short_name: "DHHA" }).run();
    db.insert(rfp_opportunities).values({ rfp_name: "FAU", issuer_name: "Florida Atlantic University", client_short_name: "FAU" }).run();
    const clients = knownClients(db)!;
    expect(statesSameThing("For Denver Health and Hospital Authority we staff 3 sites.", "Locations", "3 sites", sites, clients)).toBe(false);
    expect(statesSameThing("FAU is served from 3 sites.", "Locations", "3 sites", sites, clients)).toBe(false);
    expect(statesSameThing("We work from 3 sites.", "Florida Atlantic University: locations", "3 sites", sites, clients)).toBe(false);
    // A short name matches only in its own case and as a whole word.
    expect(statesSameThing("Our fau-lt free team works from 3 sites.", "Locations", "3 sites", sites, clients)).toBe(true);
    expect(statesSameThing("TSI works from 3 sites across the country.", "Locations", "3 sites", sites, clients)).toBe(true);
  });

  it("still offers the edit where a sentence only uses the ordinary words of a client's short name (D-659)", () => {
    const sites = { label: "Operational scale — sites", value_text: "20+ sites" };
    const db = openDb(":memory:");
    db.insert(rfp_opportunities).values({ rfp_name: "Northfield", issuer_name: "City of Northfield", client_short_name: "the City" }).run();
    const clients = knownClients(db)!;
    expect(statesSameThing("We work from 3 sites in the city center.", "Locations", "3 sites", sites, clients)).toBe(true);
    expect(statesSameThing("The City is served from 3 sites.", "Locations", "3 sites", sites, clients)).toBe(false);
  });
});
