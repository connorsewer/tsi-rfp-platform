import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import { facts_registry } from "@/lib/domain/schema";
import { seedUiFixture } from "@/lib/evals/ui-fixture";
import { writeFactRows } from "@/lib/retrieve/import";
import { demoOverlayRows } from "@/lib/retrieve/import/facts-registry";
import { factsInForce, proofOf, registryOverlayView } from "./registry";

/** Live as it stood on 2026-11-12: the registry row next to the overlay that replaced it, and the old sign-off text. */
function liveShape() {
  const db = openDb(":memory:");
  seedUiFixture(db);
  db.insert(facts_registry)
    .values({ fact_id: "registry-company-headcount", label: "Company headcount", value_text: "4,900", value_number: 4900, unit: null, source: "registry", governance: "verified", as_of: null, note: null })
    .run();
  db.update(facts_registry).set({ governance: "D1 overlay, pending Budish sign-off" }).where(eq(facts_registry.fact_id, "demo-d1-company-headcount")).run();
  return db;
}

describe("D-511: one fact each, in force, with no sign-off waiting on someone who has left", () => {
  it("lists only the fact in force, while the replaced row stays in the table", () => {
    const db = liveShape();
    const headcount = factsInForce(db).filter((r) => r.label === "Company headcount");
    expect(headcount.map((r) => r.value_text)).toEqual(["10,000+"]);
    expect(headcount[0].supersedes?.value_text).toBe("4,900");
    expect(registryOverlayView(db).some((r) => r.fact_id === "registry-company-headcount")).toBe(true);
  });

  it("writing the overlay rows as the import does clears the old sign-off text", () => {
    const db = liveShape();
    const before = factsInForce(db).find((r) => r.fact_id === "demo-d1-company-headcount")!;
    expect(proofOf(before).label).toBe("Pending approval: Budish");
    writeFactRows(db, demoOverlayRows(), { actor_id: "connor.laughlin" });
    for (const f of factsInForce(db).filter((r) => r.source !== "registry" && /overlay/i.test(r.source))) {
      expect(proofOf(f).kind).toBe("verified");
      expect(`${f.governance} ${f.note ?? ""}`).not.toMatch(/Budish/);
    }
  });
});
