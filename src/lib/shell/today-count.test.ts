import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import * as acts from "@/lib/today/acts";
import { heldRfpActs, railActs, railCounts, todayCount } from "./counts";
import { shellState } from "./state";
import { teamViewer } from "@/lib/today/viewer";
import { actorId } from "@/lib/people/ids";

vi.mock("@/lib/today/acts", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/today/acts")>();
  return { ...real, openActs: vi.fn(real.openActs), rfpActs: vi.fn(real.rfpActs) };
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

describe("todayCount", () => {
  // Counted from each test's start (mockClear would drop the wrapped implementation).
  let base = 0;
  const calls = () => openActs.mock.calls.length;
  const runs = () => calls() - base;
  beforeEach(() => {
    base = calls();
  });

  it("counts what openActs counts, and works it out once while nothing changes", () => {
    const { db } = seed();
    const n = todayCount(db, teamViewer(), NOW);
    expect(n).toBe(acts.openActs(db, teamViewer(), NOW).filter((a) => a.group !== "waiting").length);
    expect(n).toBeGreaterThan(0);
    base = calls();
    expect(todayCount(db, teamViewer(), later(20_000))).toBe(n);
    expect(railCounts(db, teamViewer(), later(30_000)).today).toBe(n);
    expect(runs()).toBe(0);
  });

  it("works it out again after a person's write, and shows the write", () => {
    const { db, rfp } = seed();
    const before = todayCount(db, teamViewer(), NOW);
    assignOwner(db, rfp.rfp_id);
    const after = todayCount(db, teamViewer(), NOW);
    expect(runs()).toBe(2);
    expect(after).toBe(before - 1);
  });

  it("works it out again every five minutes, for the clock", () => {
    const { db, rfp } = seed();
    const before = todayCount(db, teamViewer(), NOW);
    // A write with no event (none should exist) trails by at most five minutes.
    db.update(S.rfp_opportunities).set({ opportunity_owner_id: NIKKI }).where(eq(S.rfp_opportunities.rfp_id, rfp.rfp_id)).run();
    expect(todayCount(db, teamViewer(), later(4 * 60_000))).toBe(before);
    expect(todayCount(db, teamViewer(), later(5 * 60_000))).toBe(before - 1);
    expect(runs()).toBe(2);
  });

  it("follows jobs starting and finishing, not their progress ticks", () => {
    const { db, rfp } = seed();
    todayCount(db, teamViewer(), NOW);
    const job = db.insert(S.jobs).values({ kind: "extraction", rfp_id: rfp.rfp_id, status: "running", correlation_id: "c" }).returning().get();
    todayCount(db, teamViewer(), NOW);
    expect(runs()).toBe(2);
    db.update(S.jobs).set({ progress: 0.5, progress_message: "Reading page 4" }).where(eq(S.jobs.job_id, job.job_id)).run();
    todayCount(db, teamViewer(), NOW);
    expect(runs()).toBe(2);
    db.update(S.jobs).set({ status: "succeeded", finished_at: later(1000).toISOString() }).where(eq(S.jobs.job_id, job.job_id)).run();
    todayCount(db, teamViewer(), NOW);
    expect(runs()).toBe(3);
  });

  it("keeps each viewer's count apart", () => {
    const { db } = seed();
    todayCount(db, teamViewer(), NOW);
    todayCount(db, { ids: [actorId("someone.else")], keeper: false }, NOW);
    todayCount(db, teamViewer(), NOW);
    todayCount(db, { ids: [actorId("someone.else")], keeper: false }, NOW);
    expect(runs()).toBe(2);
  });

  it("uses the request's own acts when the caller has them", () => {
    const { db } = seed();
    const list = acts.openActs(db, teamViewer(), NOW);
    base = calls();
    expect(railCounts(db, teamViewer(), NOW, list).today).toBe(list.filter((a) => a.group !== "waiting").length);
    expect(runs()).toBe(0);
  });
});

describe("heldRfpActs (an RFP's own pages)", () => {
  const worked = vi.mocked(acts.rfpActs);
  const read = (db: ReturnType<typeof openDb>, rfp_id: string, now = NOW) => {
    const before = worked.mock.calls.length;
    const got = heldRfpActs(db, teamViewer(), rfp_id, now);
    const runs = worked.mock.calls.length - before;
    expect(got).toEqual(acts.rfpActs(db, teamViewer(), rfp_id, now));
    return { ids: got.map((a) => a.id), runs };
  };

  it("works the acts out once while nothing changes, and for each RFP and viewer on its own", () => {
    const { db, rfp } = seed();
    expect(read(db, rfp.rfp_id).runs).toBe(1);
    expect(read(db, rfp.rfp_id, later(20_000)).runs).toBe(0);
    expect(read(db, "another-rfp").ids).toEqual([]);
    const writer = { ids: [actorId("a.writer")], keeper: false, role: "writer" as const };
    expect(heldRfpActs(db, writer, rfp.rfp_id, NOW)).toEqual(acts.rfpActs(db, writer, rfp.rfp_id, NOW));
    expect(read(db, rfp.rfp_id).runs).toBe(0);
  });

  it("shows a press at once, a change that records no event too, and a deadline that passed", () => {
    const { db, rfp } = seed();
    const first = read(db, rfp.rfp_id).ids;
    assignOwner(db, rfp.rfp_id);
    expect(read(db, rfp.rfp_id).ids).not.toEqual(first);
    db.update(S.rfp_opportunities).set({ opportunity_owner_id: null }).where(eq(S.rfp_opportunities.rfp_id, rfp.rfp_id)).run();
    expect(read(db, rfp.rfp_id).ids).toEqual(first);
    read(db, rfp.rfp_id, later(24 * 3_600_000));
  });
});

describe("railActs with defer (the root layout)", () => {
  let base = 0;
  const runs = () => openActs.mock.calls.length - base;
  beforeEach(() => {
    base = openActs.mock.calls.length;
    // The work after the response reads the clock it runs at; hold it at NOW.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
  });
  afterEach(() => vi.useRealTimers());
  /** A stand-in for next/server's after(): holds the work until the test runs it. */
  function deferred() {
    const queue: (() => void)[] = [];
    const defer = vi.fn((work: () => void) => void queue.push(work));
    return { defer, flush: () => queue.splice(0).forEach((w) => w()) };
  }

  it("works the acts out in the request when nothing is held yet", () => {
    const { db } = seed();
    const { defer } = deferred();
    const r = railActs(db, teamViewer(), NOW, defer);
    expect(r.held).toBe(false);
    expect(r.acts).toEqual(acts.openActs(db, teamViewer(), NOW));
    expect(defer).not.toHaveBeenCalled();
  });

  it("after a person's write, hands back the held acts and works them out once after the response", () => {
    const { db, rfp } = seed();
    const { defer, flush } = deferred();
    const before = railActs(db, teamViewer(), NOW, defer).acts;
    base = openActs.mock.calls.length;
    assignOwner(db, rfp.rfp_id);
    const first = railActs(db, teamViewer(), NOW, defer);
    expect(first).toEqual({ acts: before, held: true });
    // Presses in a row before the work runs queue one run, not one each.
    assignOwner(db, rfp.rfp_id);
    expect(railActs(db, teamViewer(), NOW, defer).held).toBe(true);
    expect(defer).toHaveBeenCalledTimes(1);
    expect(runs()).toBe(0);
    flush();
    expect(runs()).toBe(1);
    const fresh = railActs(db, teamViewer(), NOW, defer);
    expect(fresh.held).toBe(false);
    expect(fresh.acts.filter((a) => a.group !== "waiting").length).toBe(before.filter((a) => a.group !== "waiting").length - 1);
    expect(runs()).toBe(1);
  });

  it("the shell's own read, on another connection to the same file, takes the acts a page worked out after its response", () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "rail-")), "t.sqlite");
    const [pages, routes] = [openDb(file), openDb(file)];
    const { defer, flush } = deferred();
    const record = () => pages.insert(S.workflow_events).values({ correlation_id: "c", event_type: "content.edited", actor_type: "system", actor_id: "test", related_object_type: "content_item", related_object_id: "x" }).run();
    railActs(pages, teamViewer(), NOW, defer);
    record();
    railActs(pages, teamViewer(), NOW, defer);
    base = openActs.mock.calls.length;
    flush();
    expect(railActs(routes, teamViewer(), NOW).held).toBe(false);
    expect(runs()).toBe(1);
    // The other way round: the shell read first, so the page's own work after the response has nothing left to do.
    record();
    railActs(pages, teamViewer(), NOW, defer);
    railActs(routes, teamViewer(), NOW);
    flush();
    expect(runs()).toBe(2);
  });

  it("works the acts out in the request when a job or a row changed, not only events", () => {
    const { db, rfp } = seed();
    const { defer } = deferred();
    railActs(db, teamViewer(), NOW, defer);
    db.insert(S.jobs).values({ kind: "extraction", rfp_id: rfp.rfp_id, status: "running", correlation_id: "c" }).run();
    expect(railActs(db, teamViewer(), NOW, defer).held).toBe(false);
    expect(defer).not.toHaveBeenCalled();
  });

  it("without defer (Ask, /api/shell, the Today count) always reads fresh", () => {
    const { db, rfp } = seed();
    const before = todayCount(db, teamViewer(), NOW);
    assignOwner(db, rfp.rfp_id);
    expect(railActs(db, teamViewer(), NOW).held).toBe(false);
    expect(todayCount(db, teamViewer(), NOW)).toBe(before - 1);
  });

  it("the shell on Today reads fresh even with defer, so its count matches the page's list", () => {
    const { db, rfp } = seed();
    const { defer } = deferred();
    const me = { actorId: NIKKI, role: "writer" as const };
    shellState(db, "/rfps/x/requirements", teamViewer(), undefined, me, null, "full", defer);
    assignOwner(db, rfp.rfp_id);
    const onRfp = shellState(db, "/rfps/x/requirements", teamViewer(), undefined, me, null, "full", defer);
    expect(onRfp.railHeld).toBe(true);
    const onToday = shellState(db, "/today", teamViewer(), undefined, me, null, "full", defer);
    expect(onToday.railHeld).toBe(false);
    expect(onToday.counts.today).toBe(acts.openActs(db, teamViewer(), NOW).filter((a) => a.group !== "waiting").length);
  });
});
