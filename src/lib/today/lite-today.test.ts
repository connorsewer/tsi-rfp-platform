import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import { people, practice_rfps, rfp_opportunities, zoho_rfp_records } from "@/lib/domain/schema";
import type { Act } from "./acts";
import { liteToday } from "./lite-today";

// Signet Lite Today: the RFPs a person writes or owns, soonest due first, each with the one step it waits on them for.
const NOW = new Date("2026-11-16T12:00:00.000Z");

function seed() {
  const db = openDb(":memory:");
  db.insert(people).values([{ person_id: "p-maya", name: "Maya Chen" }]).run();
  const rfp = (name: string, due: string, more: Partial<typeof rfp_opportunities.$inferInsert> = {}) =>
    db.insert(rfp_opportunities).values({ rfp_name: name, issuer_name: name, lifecycle_state: "drafting", submission_deadline: due, ...more }).returning().get().rfp_id;
  const cedar = rfp("Cedar Plains Collections Services", "2026-12-02T22:00:00.000Z", { proposal_writer_ids: ["p-maya"] });
  const mn = rfp("Birch County Collections", "2026-11-17T22:00:00.000Z", { proposal_writer_ids: ["p-maya"] });
  const owned = rfp("Harbor Gas", "2026-11-20T22:00:00.000Z", { opportunity_owner_id: "p-maya" });
  rfp("Someone else's RFP", "2026-11-18T22:00:00.000Z", { proposal_writer_ids: ["p-omar"] });
  rfp("Closed RFP", "2026-11-18T22:00:00.000Z", { proposal_writer_ids: ["p-maya"], lifecycle_state: "won_closed" });
  return { db, cedar, mn, owned };
}

const act = (rfpId: string | null, title: string, href: string, more: Partial<Act> = {}): Act =>
  ({ id: `a:${title}`, kind: "approve_answer", title, objectLabel: "", rfpId, rfpName: rfpId ? "RFP" : null, dueAt: null, dueLabel: null, group: "today", evidenceSummary: "", href, formKind: "none", stage: "", priority: "normal", dueText: "Today", dueNow: true, late: false, mine: true, ...more }) as Act;

describe("Lite Today", () => {
  it("lists the open RFPs the person writes or owns, soonest due first, and no one else's", () => {
    const s = seed();
    const t = liteToday(s.db, ["p-maya"], [], NOW);
    expect(t.rows.map((r) => r.name)).toEqual(["Birch County Collections", "Harbor Gas", "Cedar Plains Collections Services"]);
    expect(t.role).toBe("write");
  });

  it("gives each RFP its one next step, the Lite tab it is on, and the first one the page's primary", () => {
    const s = seed();
    const acts = [act(s.mn, "Approve 12 clean answers", `/rfps/${s.mn}/drafting/document`), act(s.cedar, "Check the 9 rows Signet is unsure of", `/rfps/${s.cedar}/requirements`)];
    const t = liteToday(s.db, ["p-maya"], acts, NOW);
    expect(t.rows[0]).toMatchObject({ step: "Approve 12 clean answers", stage: "Draft", button: "Open the draft", mine: true, left: expect.any(String) });
    expect(t.rows[1]).toMatchObject({ step: "Nothing waits on you here now.", mine: false, button: "Open the RFP" });
    // Requirements lights Start: Plan is folded into Start (upload-to-draft P2a).
    expect(t.rows[2]).toMatchObject({ stage: "Start", button: "Open the RFP" });
  });

  it("puts the person's own acts on other RFPs under Asked of you, and none when there are none", () => {
    const s = seed();
    expect(liteToday(s.db, ["p-maya"], [], NOW).asked).toEqual([]);
    const t = liteToday(s.db, ["p-maya"], [act(null, "Lena reopened Technology", "/today?act=x")], NOW);
    expect(t.asked).toMatchObject([{ title: "Lena reopened Technology", href: "/today?act=x" }]);
  });
});

describe("Lite Today with more waiting than it lists", () => {
  const late = Array.from({ length: 9 }, (_, i) => act(null, `Late item ${i + 1}`, `/late/${i + 1}`, { group: "overdue", late: true, dueAt: "2026-11-01T12:00:00.000Z" }));
  const card = (rfpId: string | null, n = 1) => act(rfpId, `Read section ${n} again`, `/today?act=agent_request:r-${n}`, { id: `agent_request:r-${n}`, kind: "agent_request", asks: "agent.reader asks", group: "anytime", dueText: "No deadline", dueNow: false });

  it("lists an agent's card first, however many late items wait", () => {
    const { asked } = liteToday(seed().db, ["p-maya"], [...late, card(null)], NOW);
    expect(asked.map((a) => a.title)).toEqual(["Read section 1 again", "Late item 1", "Late item 2", "Late item 3", "Late item 4"]);
    expect(asked[0].detail).toBe("agent.reader asks · No deadline");
  });

  it("keeps two places for other work when many cards wait, and gives cards the places nothing else needs", () => {
    const cards = [1, 2, 3, 4, 5, 6].map((n) => card(null, n));
    const titles = (acts: Act[]) => liteToday(seed().db, ["p-maya"], acts, NOW).asked.map((a) => a.title);
    expect(titles([...late, ...cards])).toEqual(["Read section 1 again", "Read section 2 again", "Read section 3 again", "Late item 1", "Late item 2"]);
    expect(titles([late[0], ...cards])).toEqual(["Read section 1 again", "Read section 2 again", "Read section 3 again", "Read section 4 again", "Late item 1"]);
  });

  it("lists an agent's card on the person's own RFP when that RFP's row shows another step, and never twice", () => {
    const s = seed();
    const step = act(s.mn, "Approve 12 clean answers", `/rfps/${s.mn}/drafting/document`, { group: "overdue", dueAt: "2026-11-01T12:00:00.000Z" });
    const both = liteToday(s.db, ["p-maya"], [step, card(s.mn)], NOW);
    expect(both.rows[0].step).toBe("Approve 12 clean answers");
    expect(both.asked.map((a) => a.title)).toEqual(["Read section 1 again"]);
    const alone = liteToday(s.db, ["p-maya"], [card(s.mn)], NOW);
    expect(alone.rows[0]).toMatchObject({ step: "agent.reader asks: Read section 1 again", href: "/today?act=agent_request:r-1", button: "Open" });
    expect(alone.asked).toEqual([]);
  });

  it("lists the second of two cards with the same words and page", () => {
    const s = seed();
    const twins = [1, 2].map((n) => ({ ...card(s.mn, n), title: "Read section 1 again", href: `/rfps/${s.mn}` }));
    const t = liteToday(s.db, ["p-maya"], twins, NOW);
    expect(t.rows[0].step).toBe("agent.reader asks: Read section 1 again");
    expect(t.asked.map((a) => a.id)).toEqual(["agent_request:r-2"]);
  });

  it("counts everything the full list holds, and nothing that waits on someone else", () => {
    const waiting = act(null, "Waiting on an expert", "/x", { group: "waiting" });
    expect(liteToday(seed().db, ["p-maya"], [...late, card(null), waiting], NOW).needs).toBe(10);
  });
});

describe("Lite Today lists the same RFPs as Full Today", () => {
  it("leaves out CRM pipeline bids nobody has worked, and keeps the person's own practice RFP but no one else's", () => {
    const s = seed();
    const rfp = (name: string, more: Partial<typeof rfp_opportunities.$inferInsert> = {}) =>
      s.db.insert(rfp_opportunities).values({ rfp_name: name, issuer_name: name, lifecycle_state: "drafting", submission_deadline: "2026-11-30T22:00:00.000Z", ...more }).returning().get().rfp_id;
    const pipeline = rfp("CRM pipeline bid", { opportunity_owner_id: "p-maya" });
    s.db.insert(zoho_rfp_records).values({ zoho_record_id: "z-1", rfp_id: pipeline }).run();
    s.db.insert(practice_rfps).values({ rfp_id: rfp("Maya's practice RFP"), actor_id: "maya.chen" }).run();
    s.db.insert(practice_rfps).values({ rfp_id: rfp("Omar's practice RFP", { proposal_writer_ids: ["p-maya"] }), actor_id: "omar.reid" }).run();
    const names = liteToday(s.db, ["p-maya", "maya.chen"], [], NOW).rows.map((r) => r.name);
    expect(names).toContain("Maya's practice RFP");
    expect(names).not.toContain("Omar's practice RFP");
    expect(names).not.toContain("CRM pipeline bid");
    expect(liteToday(s.db, null, [], NOW).rows.map((r) => r.name)).not.toContain("Maya's practice RFP");
  });
});

describe("Lite Today with sign-in off", () => {
  it("is the team's: every open RFP, as Full Today's team queue is", () => {
    const s = seed();
    const t = liteToday(s.db, null, [], NOW);
    expect(t.role).toBe("team");
    expect(t.rows).toHaveLength(4);
  });
});
