import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import type { Principal } from "@/lib/actions/principal";
import { openDb, type Db } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { factStewardship, stewardCounts } from "@/lib/facts/stewardship";
import { runAction, type ActionDef } from "@/lib/actions/define";
import { REGISTRY_ACTIONS } from "@/lib/facts/registry-actions";
import { REGISTRY_REVERSERS } from "@/lib/facts/registry-undo";
import { nextCheckWords } from "@/lib/facts/next-check";
import { cycleChoices, cycleLabel } from "@/lib/facts/terms";
import { setEntryRecheck } from "./entry-acts";
import { libraryHealth } from "./load";
import { doneThisWeek } from "./needs-done";
import { cycleWords, keepingOf, setCycle, setExpert, undoKeeping } from "./keeping";
import { LIBRARY_ACTIONS } from "./library-actions";
import { libraryNeeds } from "./needs";
import { rechecksDue } from "./review-cadence";
import { entryPage } from "./entry-page";
import { neverSetOf } from "./never-set";
import { teamViewer } from "@/lib/today/viewer";
import { libraryFactRows } from "@/lib/facts/registry-rows";
import { cycleOptions, filterFacts } from "@/lib/facts/registry-list";
import { openActs } from "@/lib/today/acts";

const NOW = new Date("2026-11-24T15:00:00Z");
const A_YEAR_AGO = "2025-10-01T15:00:00.000Z";
const nikki: Principal = { person_id: "p-nikki", actor_id: "nikki.parker", role: "writer", via: "button", correlation_id: "never-test" };

/** A confirmed fact and an approved entry, both overdue: the entry by a stored next date in the past. */
function fixture() {
  const db = openDb(":memory:");
  const lisa = db.insert(S.people).values({ name: "Lisa Expert" }).returning().get().person_id;
  const entry = db
    .insert(S.content_items)
    .values({
      title: "TSI is a C corporation",
      content_type: "atomic_answer",
      content_text_or_reference: "TSI is a C corporation.",
      content_hash: "c-corp",
      origin: "responsive_export",
      trust_status: "approved_trusted",
      owner_id: lisa,
      review_cadence: "annual",
      last_reviewed_at: A_YEAR_AGO,
      next_review_due_at: "2026-10-01T15:00:00.000Z",
    })
    .returning()
    .get().content_item_id;
  db.insert(S.facts_registry).values({ fact_id: "f-debtnext", label: "DebtNext acquisition announced", value_text: "March 4, 2025", source: "app", governance: "registry", as_of: "2025-03-04" }).run();
  db.insert(S.fact_stewardship).values({ fact_id: "f-debtnext", owner_id: lisa, review_every_days: 365, confirmed_at: A_YEAR_AGO }).run();
  return { db, entry };
}

const rowOf = (db: Db, key: string) => keepingOf(db, NOW).find((r) => r.key === key)!;

describe("D-576 Never: an item that does not change leaves every due count, and comes back with Undo", () => {
  it("takes a confirmed fact and an approved entry out of every due list, then Undo puts both back as they were", () => {
    const { db, entry } = fixture();
    const items = [{ kind: "entry", id: entry }, { kind: "fact", id: "f-debtnext" }] as const;
    // Both are due before.
    expect(rowOf(db, `entry:${entry}`).status).toBe("overdue");
    expect(rowOf(db, "fact:f-debtnext").status).toBe("overdue");

    const done = setCycle(db, { items, every: "never", actor_id: "nikki.parker" });
    expect(done).toMatchObject({ ok: true, changed: 2 });

    for (const key of [`entry:${entry}`, "fact:f-debtnext"]) {
      const row = rowOf(db, key);
      expect(row).toMatchObject({ status: "current", dueAt: null });
      expect(cycleWords(row.cycle!)).toBe("Never");
    }
    expect(rechecksDue(db, NOW).map((r) => r.content_item_id)).not.toContain(entry);
    expect(factStewardship(db, NOW.getTime()).get("f-debtnext")).toMatchObject({ due_at: null, state: "current", review_every_days: null });
    expect(stewardCounts(db, NOW.getTime()).due).toBe(0);
    expect(libraryNeeds(db, NOW).map((n) => n.key)).not.toEqual(expect.arrayContaining([`entry:${entry}`]));
    expect(libraryNeeds(db, NOW).map((n) => n.key)).not.toEqual(expect.arrayContaining(["fact:f-debtnext"]));
    // The entry's stored date goes with Never, so no reader of the raw date counts it.
    expect(db.select().from(S.content_items).where(eq(S.content_items.content_item_id, entry)).get()!.next_review_due_at).toBeNull();

    // Undo: the fact goes back to 365 days (not the default by accident, not null), the entry to its own cadence.
    expect(undoKeeping(db, nikki, { batch_id: (done as { batch_id: string }).batch_id }).ok).toBe(true);
    expect(db.select().from(S.fact_stewardship).where(eq(S.fact_stewardship.fact_id, "f-debtnext")).get()!.review_every_days).toBe(365);
    expect(db.select().from(S.content_items).where(eq(S.content_items.content_item_id, entry)).get()!.review_cadence).toBe("annual");
    expect(db.select().from(S.content_items).where(eq(S.content_items.content_item_id, entry)).get()!.next_review_due_at).toBe("2026-10-01T15:00:00.000Z");
    expect(rowOf(db, `entry:${entry}`).status).toBe("overdue");
    expect(rowOf(db, "fact:f-debtnext").status).toBe("overdue");
  });

  it("still needs one first check: a Never fact nobody ever confirmed stays Not checked yet", () => {
    const { db } = fixture();
    db.update(S.facts_registry).set({ as_of: null }).run();
    db.update(S.fact_stewardship).set({ confirmed_at: null, review_every_days: null }).run();
    expect(rowOf(db, "fact:f-debtnext")).toMatchObject({ status: "not_checked", dueAt: null });
    expect(factStewardship(db, NOW.getTime()).get("f-debtnext")?.state).toBe("due");
  });

  it("is set and taken back through Ask the same way, for a fact and for an entry (MCP parity)", async () => {
    const { db, entry } = fixture();
    const SA: Principal = { ...nikki, via: "ask", correlation_id: "ask.nikki.t1" };
    const fact = REGISTRY_ACTIONS.fact_set_owner as unknown as ActionDef;
    expect(await fact.preview!({ fact_id: "f-debtnext", review_every_days: "never" }, { db, principal: SA })).toMatchObject({ says: expect.stringMatching(/never checked again by date$/) });
    const ran = await runAction(fact, nikki, { fact_id: "f-debtnext", review_every_days: "never" }, { db });
    expect(ran, JSON.stringify(ran)).toMatchObject({ ok: true });
    expect(rowOf(db, "fact:f-debtnext")).toMatchObject({ status: "current", dueAt: null });
    // A null in the act keeps the cycle: it does not turn Never back into a year.
    expect(await fact.preview!({ fact_id: "f-debtnext", review_every_days: null }, { db, principal: SA })).toMatchObject({ message: expect.stringMatching(/That is who keeps/) });
    const set = db.select().from(S.workflow_events).all().filter((e) => e.event_type === "fact.owner_set").at(-1)!;
    expect(REGISTRY_REVERSERS["fact.owner_set"](db, set as never, { principal: SA, undoes_turn: "t1" } as never)).toEqual({ ok: true });
    expect(db.select().from(S.fact_stewardship).get()!.review_every_days).toBe(365);

    const recheck = LIBRARY_ACTIONS.library_entry_set_recheck as unknown as ActionDef;
    expect(await recheck.preview!({ content_item_id: entry, cadence: "never" }, { db, principal: SA })).toMatchObject({ says: expect.stringContaining("not rechecked by date") });
    expect(await runAction(recheck, nikki, { content_item_id: entry, cadence: "never" }, { db })).toMatchObject({ ok: true });
    expect(rowOf(db, `entry:${entry}`)).toMatchObject({ status: "current", dueAt: null });
  });

  it("reads Never under Next check, and offers it last on the Cycle list", () => {
    const zone = "America/New_York";
    expect(nextCheckWords({ review_every_days: null, checked_at: A_YEAR_AGO, due_at: null, state: "current" }, zone)).toBe("Never");
    // Never checked at all: still one check to make.
    expect(nextCheckWords({ review_every_days: null, checked_at: null, due_at: null, state: "due" }, zone)).toBe("Due now");
    expect(cycleChoices(null).map((c) => c.label)).toEqual(["Every month", "Every 3 months", "Every 6 months", "Every year", "Every 2 years", "Never"]);
    expect(cycleChoices(45).map((c) => c.value)).toEqual(["30", "45", "90", "180", "365", "730", "never"]);
  });

  it("stays Never through an expert change, and Undo of a change from Never puts Never back", () => {
    const { db } = fixture();
    const fact = [{ kind: "fact", id: "f-debtnext" }] as const;
    setCycle(db, { items: fact, every: "never", actor_id: "nikki.parker" });
    const neil = db.insert(S.people).values({ name: "Neil Writer" }).returning().get().person_id;
    expect(setExpert(db, { items: fact, expert_id: neil, actor_id: "nikki.parker" }).ok).toBe(true);
    expect(db.select().from(S.fact_stewardship).get()!.review_every_days).toBeNull();
    const back = setCycle(db, { items: fact, every: 12, actor_id: "nikki.parker" });
    expect(rowOf(db, "fact:f-debtnext").status).toBe("overdue");
    expect(undoKeeping(db, nikki, { batch_id: (back as { batch_id: string }).batch_id }).ok).toBe(true);
    expect(db.select().from(S.fact_stewardship).get()!.review_every_days).toBeNull();
    expect(rowOf(db, "fact:f-debtnext")).toMatchObject({ status: "current", dueAt: null });
  });

  it("takes an entry's stored date with Never and back with Undo, and keeps a later import's date out of the expiring count", () => {
    const { db, entry } = fixture();
    expect(setEntryRecheck(db, { content_item_id: entry, cadence: "never", actor_id: "nikki.parker", correlation_id: "batch-1" })).toMatchObject({ ok: true });
    expect(undoKeeping(db, nikki, { batch_id: "batch-1" }).ok).toBe(true);
    const back = db.select().from(S.content_items).where(eq(S.content_items.content_item_id, entry)).get()!;
    expect(back).toMatchObject({ review_cadence: "annual", next_review_due_at: "2026-10-01T15:00:00.000Z" });
    // An import writes a past date onto an entry on Never: it does not count as expiring.
    db.update(S.content_items).set({ review_cadence: "never" }).where(eq(S.content_items.content_item_id, entry)).run();
    expect(libraryHealth(db, NOW).expiring).toBe(0);
    expect(setEntryRecheck(db, { content_item_id: entry, cadence: "never", date: "2027-01-01", actor_id: "nikki.parker" }).ok).toBe(false);
  });

  it("does not count setting Never on a due fact with no expert as work done", () => {
    const { db } = fixture();
    db.update(S.fact_stewardship).set({ owner_id: null }).run();
    setCycle(db, { items: [{ kind: "fact", id: "f-debtnext" }], every: "never", actor_id: "nikki.parker" });
    expect(doneThisWeek(db, ["nikki.parker"], NOW)).toBe(0);
  });

  it("labels the Never value on the Cycle filter", () => {
    expect(cycleLabel("never")).toBe("Never");
    expect(cycleLabel("365")).toBe("Every year");
  });

  it("is never due in Facts, on the entry page or in Today, and the item says who chose Never", () => {
    const { db, entry } = fixture();
    const due = () => ({
      facts: filterFacts(libraryFactRows(db, NOW.getTime()), { check: "due" }).map((r) => r.fact_id),
      page: entryPage(db, entry)!.cadence,
      today: openActs(db, teamViewer(), NOW).filter((a) => a.kind === "recheck_library").length,
    });
    expect(due()).toMatchObject({ facts: ["f-debtnext"], page: { overdue: true }, today: 1 });

    setCycle(db, { items: [{ kind: "entry", id: entry }, { kind: "fact", id: "f-debtnext" }], every: "never", actor_id: "nikki.parker" });
    expect(due()).toEqual({ facts: [], page: expect.objectContaining({ due: null, overdue: false }), today: 0 });
    // The Cycle filter offers Never, and its count is the facts on it.
    const rows = libraryFactRows(db, NOW.getTime());
    expect(cycleOptions(rows)).toContain("never");
    expect(filterFacts(rows, { cycle: "never" }).map((r) => r.fact_id)).toEqual(["f-debtnext"]);
    // Who chose it, and when: an expert change later keeps Never but is not the choice.
    const neil = db.insert(S.people).values({ name: "Neil Writer" }).returning().get().person_id;
    setExpert(db, { items: [{ kind: "fact", id: "f-debtnext" }], expert_id: neil, actor_id: "neil.writer" });
    expect(neverSetOf(db, { kind: "fact", id: "f-debtnext" })).toMatchObject({ by: "nikki.parker" });
    expect(entryPage(db, entry)!.detail.neverSet).toMatchObject({ by: "nikki.parker" });
    // Back on a cycle: no one chose Never now.
    setCycle(db, { items: [{ kind: "fact", id: "f-debtnext" }], every: 12, actor_id: "nikki.parker" });
    expect(neverSetOf(db, { kind: "fact", id: "f-debtnext" })).toBeNull();
  });
});
