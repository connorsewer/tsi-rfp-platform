import { describe, expect, expectTypeOf, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { chainStatus } from "@/lib/chain/status";
import { railCounts, todayCount } from "@/lib/shell/counts";
import { TEAM_QUEUE } from "@/lib/shell/actor";
import { actorId, personId, type ActorId, type PersonId } from "@/lib/people/ids";
import { openActs, rfpActs } from "./acts";
import { liteToday } from "./lite-today";
import { isViewerId, peopleViewer, teamViewer, viewerOf, type Viewer } from "./viewer";

/**
 * Primitive obsession PR 4: whose queue a page reads is a Viewer, built in one place. A bare actor id
 * used to stand for a person and dropped their People row, so acts stored against the row were not theirs.
 */
const NOW = new Date("2026-11-16T15:00:00.000Z");

function seed() {
  const db = openDb(":memory:");
  const maya = db.insert(S.people).values({ name: "Maya Chen" }).returning().get();
  const rfp_id = db
    .insert(S.rfp_opportunities)
    .values({ rfp_name: "Billing services", issuer_name: "County", lifecycle_state: "drafting", rfp_lead_id: maya.person_id, submission_deadline: "2026-12-02T22:00:00.000Z", submission_timezone: "America/New_York" })
    .returning()
    .get().rfp_id;
  db.insert(S.requirements).values({ rfp_id, requirement_text: "Describe your escalation path.", normalized_requirement: "escalation", category: "service", kind: "question", ordinal: 1, proposed_domain_owner_id: maya.person_id }).run();
  return { db, rfp_id, maya: maya.person_id };
}

describe("a person's queue holds both their ids", () => {
  it("counts an act stored against their People row on Today, the rail and the RFP's next step", () => {
    const { db, rfp_id, maya } = seed();
    const signedIn = viewerOf({ person_id: maya, actor_id: "maya.chen", role: "writer" });
    const mine = openActs(db, signedIn, NOW).filter((a) => a.mine && a.rfpId === rfp_id);
    expect(mine.some((a) => a.kind === "draft_assigned")).toBe(true);
    expect(todayCount(db, signedIn, NOW)).toBeGreaterThan(0);
    expect(railCounts(db, signedIn, NOW).today).toBe(todayCount(db, signedIn, NOW));
    expect(rfpActs(db, signedIn, rfp_id, NOW).filter((a) => a.mine).map((a) => a.id)).toEqual(mine.map((a) => a.id));
    expect(chainStatus(db, rfp_id, signedIn, NOW).waiting).not.toBeNull();
    // The bare actor id, as it was once passed: the People row's acts are not found.
    const bare = viewerOf({ actor_id: "maya.chen" });
    expect(openActs(db, bare, NOW).some((a) => a.mine && a.rfpId === rfp_id)).toBe(false);
    expect(chainStatus(db, rfp_id, bare, NOW).waiting).toBeNull();
  });

  it("builds each queue one way", () => {
    expect(viewerOf({ person_id: "p-1", actor_id: "maya.chen", role: "super_admin" })).toEqual({ ids: ["p-1", "maya.chen"], keeper: true, role: "super_admin" });
    expect(viewerOf({ person_id: "p-1", actor_id: "maya.chen", role: "writer" })).toEqual({ ids: ["p-1", "maya.chen"], keeper: false, role: "writer" });
    // An agent with no account reads only its own acts: no People row, no keeping, no role.
    expect(viewerOf({ actor_id: "agent.one" })).toEqual({ ids: ["agent.one"], keeper: false });
    expect(teamViewer()).toEqual({ ids: [TEAM_QUEUE], keeper: true });
    expect(peopleViewer([])).toEqual({ ids: [], keeper: false });
    expect(isViewerId(peopleViewer(["p-1"]), "p-1")).toBe(true);
    expect(isViewerId(peopleViewer(["p-1"]), null)).toBe(false);
  });

  it("an agent with no account sees none of a person's acts", () => {
    const { db, rfp_id } = seed();
    expect(openActs(db, viewerOf({ actor_id: "agent.one" }), NOW).filter((a) => a.mine && a.rfpId === rfp_id)).toEqual([]);
  });

  it("names no one for an RFP with no people, and reads no one's acts", () => {
    const { db, rfp_id } = seed();
    expect(rfpActs(db, peopleViewer([]), rfp_id, NOW).filter((a) => a.mine)).toEqual([]);
  });
});

describe("Lite Today", () => {
  it("with sign-in off lists every open RFP, with the team queue's next step", () => {
    const { db, rfp_id } = seed();
    const t = liteToday(db, null, openActs(db, teamViewer(), NOW), NOW);
    expect(t.rows.map((r) => r.rfp_id)).toEqual([rfp_id]);
    expect(t.rows[0].mine).toBe(true);
  });

  it("lists a super admin's own RFPs only, not the library's upkeep", () => {
    const { db, rfp_id, maya } = seed();
    db.insert(S.rfp_opportunities).values({ rfp_name: "Someone else's", issuer_name: "City", lifecycle_state: "drafting" }).run();
    const admin = viewerOf({ person_id: maya, actor_id: "maya.chen", role: "super_admin" });
    const t = liteToday(db, [maya], openActs(db, admin, NOW), NOW);
    expect(t.rows.map((r) => r.rfp_id)).toEqual([rfp_id]);
    expect(t.asked.some((a) => a.id.startsWith("directory_gaps") || a.id.startsWith("library_review"))).toBe(false);
  });
});

describe("ids have their own types", () => {
  it("keeps a bare string out of a queue and out of an id", () => {
    expectTypeOf(personId("p-1")).toEqualTypeOf<PersonId>();
    expectTypeOf(actorId("maya.chen")).toEqualTypeOf<ActorId>();
    expectTypeOf<string>().not.toMatchTypeOf<PersonId>();
    expectTypeOf<string>().not.toMatchTypeOf<Viewer>();
    expectTypeOf<PersonId>().not.toEqualTypeOf<ActorId>();
    const { db, rfp_id } = seed();
    // @ts-expect-error A queue is a Viewer, never a bare id.
    expect(() => chainStatus(db, rfp_id, "nikki.parker", NOW)).toBeDefined();
    // @ts-expect-error A bare id is not one of the viewer's ids.
    const literal: Viewer = { ids: ["nikki.parker"], keeper: false };
    expect(literal.keeper).toBe(false);
  });
});
