import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import { facts_registry, workflow_events } from "@/lib/domain/schema";
import { keptFactFields, setFactDetails } from "./details";

function seed() {
  const db = openDb(":memory:");
  db.insert(facts_registry).values({ fact_id: "up", label: "Uptime", value_text: "99.9%", unit: "hours", source: "registry", governance: "verified" }).run();
  db.insert(facts_registry).values({ fact_id: "hc", label: "Employees", value_text: "4,900", source: "registry", governance: "verified" }).run();
  db.insert(facts_registry).values({ fact_id: "hc-d1", label: "Employees", value_text: "10,000+", source: "demo_overlay", governance: "verified" }).run();
  db.insert(facts_registry).values({ fact_id: "certs", label: "Certifications", value_text: "SOC 2", source: "registry", governance: "verified" }).run();
  const row = (id: string) => db.select().from(facts_registry).where(eq(facts_registry.fact_id, id)).get()!;
  return { db, row };
}

describe("a fact's name and unit (D-213)", () => {
  it("renames and fixes the unit with one event, and a KB import keeps both", () => {
    const { db, row } = seed();
    expect(setFactDetails(db, { fact_id: "up", label: " Platform  uptime ", unit: "percent", actor_id: "connor.laughlin" })).toMatchObject({ ok: true, message: expect.stringContaining("Renamed to Platform uptime. Unit set to percent.") });
    expect(row("up")).toMatchObject({ label: "Platform uptime", unit: "percent", set_in_app: { label: { by: "connor.laughlin" }, unit: { by: "connor.laughlin" } } });
    expect(db.select().from(workflow_events).where(eq(workflow_events.event_type, "fact.details_set")).all()).toHaveLength(1);
    const v = { value_number: null, as_of: null, note: null };
    expect(keptFactFields({ label: "Uptime", unit: "hours", value_text: "99.95%", ...v }, row("up"))).toEqual({ label: "Platform uptime", unit: "percent", value_text: "99.95%", ...v });
    expect(keptFactFields({ label: "Employees", unit: null, value_text: "4,900", ...v }, row("hc"))).toEqual({ label: "Employees", unit: null, value_text: "4,900", ...v });
    expect(setFactDetails(db, { fact_id: "up", unit: null, actor_id: "connor.laughlin" })).toMatchObject({ ok: true, message: "Unit cleared." });
  });

  it("keeps the names the checks find facts by, and refuses a clash or no change", () => {
    const { db } = seed();
    expect(setFactDetails(db, { fact_id: "certs", label: "Certs", actor_id: "c.l" }).ok).toBe(false);
    expect(setFactDetails(db, { fact_id: "up", label: "certifications", actor_id: "c.l" }).ok).toBe(false);
    expect(setFactDetails(db, { fact_id: "hc", label: "Headcount", actor_id: "c.l" }).ok).toBe(false);
    // The overlay finds its KB row by name, even before an import brings the overlay row in.
    db.insert(facts_registry).values({ fact_id: "kb-hc", label: "Company headcount", value_text: "4,900", source: "registry", governance: "verified" }).run();
    expect(setFactDetails(db, { fact_id: "kb-hc", label: "Staff", actor_id: "c.l" })).toMatchObject({ ok: false, message: "The overlay replaces this fact by its name, so that name stays." });
    expect(setFactDetails(db, { fact_id: "up", label: "Company headcount", actor_id: "c.l" }).ok).toBe(false);
    expect(setFactDetails(db, { fact_id: "up", label: "employees", actor_id: "c.l" })).toMatchObject({ ok: false, message: 'The registry already has "Employees". Pick another name.' });
    expect(setFactDetails(db, { fact_id: "up", label: "Uptime", unit: "hours", actor_id: "c.l" })).toMatchObject({ ok: false, message: "Nothing changed." });
    expect(setFactDetails(db, { fact_id: "up", label: "", actor_id: "c.l" }).ok).toBe(false);
  });
});
