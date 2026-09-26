import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import * as acts from "@/lib/today/acts";
import { railCounts, todayCount } from "./counts";

vi.mock("@/lib/today/acts", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/today/acts")>();
  return { ...real, openActs: vi.fn(real.openActs) };
});
const openActs = vi.mocked(acts.openActs);

const NIKKI = "nikki.parker";
const NOW = new Date("2026-09-23T12:00:10.000Z");
const later = (ms: number) => new Date(NOW.getTime() + ms);

/** An RFP in drafting with nobody accountable and a kickoff today: one "assign an owner" act. */
function seed() {
  const db = openDb(":memory:");
  const rfp = db
    .insert(S.rfp_opportunities)
    .values({ rfp_name: "Test RFP", issuer_name: "Issuer", lifecycle_state: "drafting", package_completeness_state: "complete_attested", submission_deadline: "2026-10-20T12:00:00.000Z" })
    .returning()
    .get();
  db.insert(S.project_milestones).values({ rfp_id: rfp.rfp_id, milestone_type: "kickoff", title: "Kickoff", planned_at: "2026-09-23T15:00:00.000Z" }).run();
  return { db, rfp };
}

/** What the RFP header's Assign does (work/actions.ts assignOwner): the row, then its event. */
function assignOwner(db: ReturnType<typeof openDb>, rfp_id: string) {
  db.update(S.rfp_opportunities).set({ opportunity_owner_id: NIKKI }).where(eq(S.rfp_opportunities.rfp_id, rfp_id)).run();
  db.insert(S.workflow_events)
    .values({ correlation_id: rfp_id, rfp_id, event_type: "rfp.owner_assigned", actor_type: "user", actor_id: NIKKI, related_object_type: "rfp_opportunity", related_object_id: rfp_id })
    .run();
}

describe("todayCount (audit N3)", () => {
  // Counted from each test's start (mockClear would drop the wrapped implementation).
  let base = 0;
  const calls = () => openActs.mock.calls.length;
  const runs = () => calls() - base;
  beforeEach(() => {
    base = calls();
  });

  it("counts what openActs counts, and works it out once while nothing changes", () => {
    const { db } = seed();
    const n = todayCount(db, NIKKI, NOW);
    expect(n).toBe(acts.openActs(db, NIKKI, NOW).filter((a) => a.group !== "waiting").length);
    expect(n).toBeGreaterThan(0);
    base = calls();
    expect(todayCount(db, NIKKI, later(20_000))).toBe(n);
    expect(railCounts(db, NIKKI, later(30_000)).today).toBe(n);
    expect(runs()).toBe(0);
  });

  it("works it out again after a person's write, and shows the write", () => {
    const { db, rfp } = seed();
    const before = todayCount(db, NIKKI, NOW);
    assignOwner(db, rfp.rfp_id);
    const after = todayCount(db, NIKKI, NOW);
    expect(runs()).toBe(2);
    expect(after).toBe(before - 1);
  });

  it("works it out again when the minute turns", () => {
    const { db, rfp } = seed();
    const before = todayCount(db, NIKKI, NOW);
    // A write with no event (none should exist) trails by at most the rest of the minute.
    db.update(S.rfp_opportunities).set({ opportunity_owner_id: NIKKI }).where(eq(S.rfp_opportunities.rfp_id, rfp.rfp_id)).run();
    expect(todayCount(db, NIKKI, later(40_000))).toBe(before);
    expect(todayCount(db, NIKKI, later(60_000))).toBe(before - 1);
    expect(runs()).toBe(2);
  });

  it("follows jobs starting and finishing, not their progress ticks", () => {
    const { db, rfp } = seed();
    todayCount(db, NIKKI, NOW);
    const job = db.insert(S.jobs).values({ kind: "extraction", rfp_id: rfp.rfp_id, status: "running", correlation_id: "c" }).returning().get();
    todayCount(db, NIKKI, NOW);
    expect(runs()).toBe(2);
    db.update(S.jobs).set({ progress: 0.5, progress_message: "Reading page 4" }).where(eq(S.jobs.job_id, job.job_id)).run();
    todayCount(db, NIKKI, NOW);
    expect(runs()).toBe(2);
    db.update(S.jobs).set({ status: "succeeded", finished_at: later(1000).toISOString() }).where(eq(S.jobs.job_id, job.job_id)).run();
    todayCount(db, NIKKI, NOW);
    expect(runs()).toBe(3);
  });

  it("keeps each viewer's count apart", () => {
    const { db } = seed();
    todayCount(db, NIKKI, NOW);
    todayCount(db, { ids: ["someone.else"], keeper: false }, NOW);
    todayCount(db, NIKKI, NOW);
    todayCount(db, { ids: ["someone.else"], keeper: false }, NOW);
    expect(runs()).toBe(2);
  });

  it("uses the request's own acts when the caller has them", () => {
    const { db } = seed();
    const list = acts.openActs(db, NIKKI, NOW);
    base = calls();
    expect(railCounts(db, NIKKI, NOW, list).today).toBe(list.filter((a) => a.group !== "waiting").length);
    expect(runs()).toBe(0);
  });
});
