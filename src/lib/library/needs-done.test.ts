import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { confirmFact } from "@/lib/facts/stewardship";
import { recordTrustDecisionCore } from "./trust-decision-record";
import { doneThisWeek, weekStart } from "./needs-done";
import { libraryNeeds } from "./needs";

describe("D-548 done this week", () => {
  it("starts the week at Monday 00:00 on TSI's clock", () => {
    // Wednesday afternoon Eastern: Monday 00:00 EST is 05:00 UTC.
    expect(weekStart(new Date("2026-11-18T15:00:00Z")).toISOString()).toBe("2026-11-16T05:00:00.000Z");
    // Monday 02:00 UTC is still Sunday evening in New York: last week's Monday.
    expect(weekStart(new Date("2026-11-16T02:00:00Z")).toISOString()).toBe("2026-11-09T05:00:00.000Z");
    // Sunday late evening Eastern stays in the week that began six days before.
    expect(weekStart(new Date("2026-11-23T03:00:00Z")).toISOString()).toBe("2026-11-16T05:00:00.000Z");
  });

  it("counts a confirmed fact and an approved entry once each, and an undone one not at all", () => {
    const db = openDb(":memory:");
    const ana = db.insert(S.people).values({ name: "Ana Owner" }).returning().get().person_id;
    db.insert(S.facts_registry).values({ fact_id: "f1", label: "Employees", value_text: "4,900", source: "app", governance: "registry", as_of: "2025-01-01" }).run();
    db.insert(S.fact_stewardship).values({ fact_id: "f1", owner_id: ana }).run();
    const entry = db
      .insert(S.content_items)
      .values({ title: "Data security", content_type: "atomic_answer", content_text_or_reference: "We encrypt data.", content_hash: "h", origin: "responsive_export", trust_status: "review_needed", owner_id: ana })
      .returning()
      .get().content_item_id;
    const ids = ["ana.owner", ana];
    expect(libraryNeeds(db).map((i) => i.key).sort()).toEqual([`entry:${entry}`, "fact:f1"]);
    expect(doneThisWeek(db, ids)).toBe(0);

    expect(confirmFact(db, { fact_id: "f1", actor_id: ana }).ok).toBe(true);
    expect(doneThisWeek(db, ids)).toBe(1);
    expect(recordTrustDecisionCore(db, { content_item_id: entry, choice: "approve_trusted", note: "Checked", actor_id: ana }).ok).toBe(true);
    expect(libraryNeeds(db)).toEqual([]);
    expect(doneThisWeek(db, ids)).toBe(2);
    // Someone else's work is not Ana's.
    expect(doneThisWeek(db, ["ben.other"])).toBe(0);

    // Undo puts the entry back on the list, so it no longer counts as done.
    db.update(S.content_items).set({ trust_status: "review_needed" }).where(eq(S.content_items.content_item_id, entry)).run();
    expect(doneThisWeek(db, ids)).toBe(1);
  });
});

describe("D-548 done this week leaves routine work out", () => {
  it("does not count approving an entry that waited on nobody, nor naming an owner where there was one", async () => {
    const { assignContentOwner } = await import("./owner");
    const db = openDb(":memory:");
    const ana = db.insert(S.people).values({ name: "Ana Owner" }).returning().get().person_id;
    const ben = db.insert(S.people).values({ name: "Ben Other" }).returning().get().person_id;
    const entry = db
      .insert(S.content_items)
      .values({ title: "Office hours", content_type: "atomic_answer", content_text_or_reference: "Nine to five.", content_hash: "h2", origin: "responsive_export", trust_status: "approved_trusted", owner_id: ana, last_reviewed_at: new Date().toISOString() })
      .returning()
      .get().content_item_id;
    expect(libraryNeeds(db)).toEqual([]);
    expect(assignContentOwner(db, { content_item_id: entry, owner_id: ben, actor_id: ana }).ok).toBe(true);
    expect(recordTrustDecisionCore(db, { content_item_id: entry, choice: "reference_only", note: "Old", actor_id: ana }).ok).toBe(true);
    expect(doneThisWeek(db, [ana])).toBe(0);
  });

  it("does not count confirming a fact that was not due", () => {
    const db = openDb(":memory:");
    const ana = db.insert(S.people).values({ name: "Ana Owner" }).returning().get().person_id;
    db.insert(S.facts_registry).values({ fact_id: "f2", label: "Clients", value_text: "1,000", source: "app", governance: "registry", as_of: "2025-01-01" }).run();
    db.insert(S.fact_stewardship).values({ fact_id: "f2", owner_id: ana, confirmed_at: new Date(Date.now() - 30 * 86_400_000).toISOString() }).run();
    expect(libraryNeeds(db)).toEqual([]);
    expect(confirmFact(db, { fact_id: "f2", actor_id: ana }).ok).toBe(true);
    expect(doneThisWeek(db, [ana])).toBe(0);
  });
});
