import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import type { Act, ActGroup } from "@/lib/today/acts";
import { RAIL_RFPS, railRfps } from "./rail-rfps";
import { viewerOf } from "@/lib/today/viewer";
import { personId, actorId } from "@/lib/people/ids";

// The rail's "Your RFPs", sorted by what needs the person.

const NIKKI = "nikki.parker";
const NOW = new Date("2026-10-12T15:00:00.000Z");
/** Nikki signed in as a writer. A bare "nikki.parker" is the team queue (sign-in off), which keeps every RFP. */
const ME = { ids: [personId("p-nikki"), actorId(NIKKI)], keeper: false };

function setup() {
  const db = openDb(":memory:");
  const rfp = (rfp_name: string, over: Partial<typeof S.rfp_opportunities.$inferInsert> = {}) =>
    db
      .insert(S.rfp_opportunities)
      .values({ rfp_name, issuer_name: rfp_name, lifecycle_state: "drafting", ...over })
      .returning()
      .get().rfp_id;
  return { db, rfp };
}

const act = (rfpId: string, group: ActGroup, over: Partial<Act> = {}): Act =>
  ({
    id: `x:${rfpId}:${group}`,
    rfpId,
    group,
    mine: true,
    dueNow: group === "overdue" || group === "due_today",
    ...over,
  }) as Act;

const names = (rows: { name: string }[]) => rows.map((r) => r.name);

describe("railRfps", () => {
  it("lists the RFPs the person leads, owns or writes on, and no one else's", () => {
    const { db, rfp } = setup();
    rfp("Led", { rfp_lead_id: NIKKI });
    rfp("Owned", { opportunity_owner_id: NIKKI });
    rfp("Written", { proposal_writer_ids: ["someone", NIKKI] });
    rfp("Theirs", { rfp_lead_id: "neil.brooks" });
    expect(names(railRfps(db, ME, [], NOW)).sort()).toEqual(["Led", "Owned", "Written"]);
  });

  it("counts an RFP with an open act of the person's, but not one that waits on someone else or isn't theirs", () => {
    const { db, rfp } = setup();
    const acted = rfp("Acted");
    const waits = rfp("Waits");
    const others = rfp("Others");
    const rows = railRfps(db, ME, [act(acted, "later"), act(waits, "waiting"), act(others, "due_today", { mine: false })], NOW);
    expect(names(rows)).toEqual(["Acted"]);
  });

  it("sorts by the earliest act group, then the person's other RFPs, then the deadline, then the name", () => {
    const { db, rfp } = setup();
    rfp("No act, sooner", { rfp_lead_id: NIKKI, submission_deadline: "2026-10-13T17:00:00.000Z" });
    const anytime = rfp("Anytime", { rfp_lead_id: NIKKI });
    const week = rfp("This week", { rfp_lead_id: NIKKI });
    const overdue = rfp("Overdue", { rfp_lead_id: NIKKI });
    const todayB = rfp("B today", { rfp_lead_id: NIKKI, submission_deadline: "2026-10-30T17:00:00.000Z" });
    const todayA = rfp("A today", { rfp_lead_id: NIKKI, submission_deadline: "2026-10-30T17:00:00.000Z" });
    const todayEarly = rfp("Z today, due first", { rfp_lead_id: NIKKI, submission_deadline: "2026-10-20T17:00:00.000Z" });
    const acts = [act(anytime, "anytime"), act(week, "this_week"), act(week, "later"), act(overdue, "overdue"), act(todayB, "due_today"), act(todayA, "due_today"), act(todayEarly, "due_today")];
    const rows = railRfps(db, ME, acts, NOW);
    expect(rows).toHaveLength(RAIL_RFPS);
    expect(names(rows)).toEqual(["Overdue", "Z today, due first", "A today", "B today", "This week"]);
    expect(names(railRfps(db, ME, [], NOW))).toEqual(["No act, sooner", "Z today, due first", "A today", "B today", "Anytime"]);
  });

  it("dots only an RFP with an overdue or due-today act, and says its deadline in Today's words", () => {
    const { db, rfp } = setup();
    const now = rfp("Now", { rfp_lead_id: NIKKI, submission_deadline: "2026-10-12T20:00:00.000Z" });
    const soon = rfp("Soon", { rfp_lead_id: NIKKI, submission_deadline: "2026-10-16T17:00:00.000Z" });
    rfp("Open", { rfp_lead_id: NIKKI });
    const rows = railRfps(db, ME, [act(now, "due_today"), act(soon, "this_week")], NOW);
    expect(rows.map((r) => [r.name, r.due, r.waiting])).toEqual([
      ["Now", "Today", true],
      ["Soon", "Fri, Oct 16", false],
      ["Open", null, false],
    ]);
  });

  it("leaves out sent, closed and duplicate-closed bids, as the RFPs count does", () => {
    const { db, rfp } = setup();
    rfp("Live", { rfp_lead_id: NIKKI });
    for (const state of ["submitted", "awaiting_outcome", "won_closed", "lost_closed", "cancelled_closed", "no_pursue_closed", "withdrawn_closed"] as const) {
      rfp(state, { rfp_lead_id: NIKKI, lifecycle_state: state });
    }
    const ids = db.select().from(S.rfp_opportunities).all().map((r) => r.rfp_id);
    expect(names(railRfps(db, ME, ids.map((id) => act(id, "overdue")), NOW))).toEqual(["Live"]);
  });

  it("shows a person's own practice RFP only to them, and only while they're working it (D-132)", () => {
    const { db, rfp } = setup();
    const mine = rfp("My practice", { rfp_lead_id: NIKKI, proposal_writer_ids: ["dani.smathers"] });
    const retired = rfp("Old practice", { rfp_lead_id: NIKKI });
    const theirs = rfp("Dani's practice", { rfp_lead_id: NIKKI, proposal_writer_ids: ["dani.smathers"] });
    db.insert(S.practice_rfps).values([
      { rfp_id: mine, actor_id: NIKKI },
      { rfp_id: retired, actor_id: NIKKI, retired_at: "2026-10-01T00:00:00.000Z" },
      { rfp_id: theirs, actor_id: "dani.smathers" },
    ]).run();
    expect(names(railRfps(db, ME, [], NOW))).toEqual(["My practice"]);
    expect(names(railRfps(db, viewerOf({ actor_id: "dani.smathers" }), [], NOW))).toEqual(["Dani's practice"]);
  });

  it("is empty for a person with no RFPs of their own", () => {
    const { db, rfp } = setup();
    rfp("Someone's", { rfp_lead_id: "neil.brooks" });
    expect(railRfps(db, { ids: [personId("p-expert"), actorId("expert.one")], keeper: false, role: "viewer" }, [], NOW)).toEqual([]);
  });

  it("gives a super admin every live RFP, still without someone else's practice RFP or a sent, closed or duplicate bid", () => {
    const { db, rfp } = setup();
    rfp("Neil's", { rfp_lead_id: "neil.brooks", submission_deadline: "2026-10-20T17:00:00.000Z" });
    rfp("Nobody's");
    rfp("Duplicate", { lifecycle_state: "cancelled_closed" });
    rfp("Sent", { lifecycle_state: "submitted" });
    const practice = rfp("Dani's practice");
    const own = rfp("My practice");
    db.insert(S.practice_rfps).values([
      { rfp_id: practice, actor_id: "dani.smathers" },
      { rfp_id: own, actor_id: NIKKI },
    ]).run();
    const admin = { ids: [personId("p-nikki"), actorId(NIKKI)], keeper: true, role: "super_admin" as const };
    expect(names(railRfps(db, admin, [], NOW))).toEqual(["Neil's", "My practice", "Nobody's"]);
  });

  it("marks an RFP the person's own when they are on its team or an act of theirs waits on them, as the header and Today do (D-355)", () => {
    const { db, rfp } = setup();
    rfp("Led", { rfp_lead_id: NIKKI });
    const acted = rfp("Acted");
    const keeper = { ids: [personId("p-nikki"), actorId(NIKKI)], keeper: true };
    rfp("Someone else's", { rfp_lead_id: "neil.brooks" });
    const rows = railRfps(db, keeper, [act(acted, "overdue")], NOW);
    const mine = Object.fromEntries(rows.map((r) => [r.name, r.mine]));
    expect(mine).toEqual({ Led: true, Acted: true, "Someone else's": false });
  });
});
