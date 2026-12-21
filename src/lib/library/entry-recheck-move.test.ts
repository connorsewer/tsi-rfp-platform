import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import type { Principal } from "@/lib/actions/principal";
import { runAction, type ActionDef } from "@/lib/actions/define";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { setEntryRecheck } from "./entry-acts";
import { undoKeeping } from "./keeping";
import { LIBRARY_ACTIONS } from "./library-actions";
import { entryCycleOptions } from "./review-cadence";

const nikki: Principal = { person_id: "p-nikki", actor_id: "nikki.parker", role: "writer", via: "button", correlation_id: "recheck-move-test" };

/** An approved entry reviewed on Oct 1, 2026, with its stored next date a year on. */
function fixture() {
  const db = openDb(":memory:");
  const id = db
    .insert(S.content_items)
    .values({
      title: "TSI accepts ACH and card payments",
      content_type: "atomic_answer",
      content_text_or_reference: "ACH and card.",
      content_hash: "pay",
      origin: "responsive_export",
      trust_status: "approved_trusted",
      last_reviewed_at: "2026-10-01T15:00:00.000Z",
      next_review_due_at: "2027-10-01T15:00:00.000Z",
    })
    .returning()
    .get().content_item_id;
  const row = () => db.select().from(S.content_items).where(eq(S.content_items.content_item_id, id)).get()!;
  return { db, id, row };
}

describe("D-576 follow-up: a cycle change moves an entry's stored next date, and Undo takes both back", () => {
  it("moves the date to the last review plus the new cycle, and Undo puts the cycle and the date back", () => {
    const { db, id, row } = fixture();
    const r = setEntryRecheck(db, { content_item_id: id, cadence: "quarterly", actor_id: "nikki.parker", correlation_id: "batch-q" });
    expect(r).toMatchObject({ ok: true, batch_id: "batch-q", message: "Schedule saved. The next recheck date moved with it." });
    expect(row()).toMatchObject({ review_cadence: "quarterly" });
    expect(row().next_review_due_at!.slice(0, 10)).toBe("2027-01-01");

    // Back to the topic's schedule (a year by default): the date moves again.
    setEntryRecheck(db, { content_item_id: id, cadence: null, actor_id: "nikki.parker", correlation_id: "batch-p" });
    expect(row().next_review_due_at!.slice(0, 10)).toBe("2027-10-01");

    expect(undoKeeping(db, nikki, { batch_id: "batch-p" }).ok).toBe(true);
    expect(row()).toMatchObject({ review_cadence: "quarterly" });
    expect(undoKeeping(db, nikki, { batch_id: "batch-q" }).ok).toBe(true);
    expect(row()).toMatchObject({ review_cadence: null, next_review_due_at: "2027-10-01T15:00:00.000Z" });
  });

  it("keeps a date the person picks in the same save, and leaves an entry with no stored date as it is", () => {
    const { db, id, row } = fixture();
    setEntryRecheck(db, { content_item_id: id, cadence: "monthly", date: "2027-05-05", actor_id: "nikki.parker" });
    expect(row().next_review_due_at!.slice(0, 10)).toBe("2027-05-05");

    db.update(S.content_items).set({ next_review_due_at: null }).run();
    setEntryRecheck(db, { content_item_id: id, cadence: "biennial", actor_id: "nikki.parker" });
    expect(row()).toMatchObject({ review_cadence: "biennial", next_review_due_at: null });
  });

  it("comes with Undo on the page: the act hands back its batch, and the Undo act takes it back", async () => {
    const { db, id, row } = fixture();
    const set = LIBRARY_ACTIONS.library_entry_set_recheck as unknown as ActionDef;
    const undo = LIBRARY_ACTIONS.library_bulk_undo as unknown as ActionDef;
    const ran = (await runAction(set, nikki, { content_item_id: id, cadence: "semiannual" }, { db })) as { ok: boolean; batch_id?: string };
    expect(ran).toMatchObject({ ok: true, batch_id: "recheck-move-test" });
    expect(row().next_review_due_at!.slice(0, 10)).toBe("2027-04-01");
    expect(await runAction(undo, { ...nikki, correlation_id: "undo-1" }, { batch_id: ran.batch_id }, { db })).toMatchObject({ ok: true });
    expect(row()).toMatchObject({ review_cadence: null, next_review_due_at: "2027-10-01T15:00:00.000Z" });
  });

  it("offers one line per cycle: the cycle that matches the topic's schedule is left out unless the entry is on it", () => {
    // No topic: the policy default is a year.
    expect(entryCycleOptions([])).toEqual(["monthly", "quarterly", "semiannual", "biennial", "never"]);
    expect(entryCycleOptions([], "annual")).toEqual(["monthly", "quarterly", "semiannual", "annual", "biennial", "never"]);
    // Pricing is every 6 months by policy.
    expect(entryCycleOptions(["pricing"])).toEqual(["monthly", "quarterly", "annual", "biennial", "never"]);
  });
});
