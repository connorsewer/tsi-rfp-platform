import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import { openDb, type Db } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { draftsLeft } from "@/lib/draft/batch";
import { startJob } from "@/lib/extract/jobs";
import { log } from "@/lib/log/logger";
import { stillHoldsRows } from "./rows-lease";
import { CAPACITY, claimNext, defineJobKind, drain, enqueue, interruptStale, isPassingFailure, MAX_ATTEMPTS, RESTARTED, startWorker, STALE_MS, vouch } from "./queue";

const offline = { generate: async () => { throw new Error("offline"); }, judge: async () => { throw new Error("offline"); } } as unknown as AiGateway;

// Test kinds: one that succeeds, one the AI service never answers, one that fails for good.
defineJobKind("t_ok", {
  run: async ({ db, job }) => {
    db.update(S.jobs).set({ status: "succeeded", progress: 1, finished_at: new Date().toISOString() }).where(eq(S.jobs.job_id, job.job_id)).run();
  },
});
defineJobKind("t_flaky", { run: async () => { throw new Error("fetch failed"); }, again: (_db, job) => job.payload });
defineJobKind("t_broken", { run: async () => { throw new Error("The package has no text."); }, again: (_db, job) => job.payload });
defineJobKind("t_once", { run: async () => {} });
let heldRuns: Array<() => void> = [];
defineJobKind("t_limited", { limit: 2, run: () => new Promise<void>((resolve) => { heldRuns.push(resolve); }) });
defineJobKind("t_one", { limit: 1, run: async () => {} });
const startedFor: string[] = [];
defineJobKind("t_for", {
  run: async ({ db, job }) => {
    startedFor.push(String(job.payload.actor_id ?? "nobody"));
    db.update(S.jobs).set({ status: "succeeded", progress: 1, finished_at: new Date().toISOString() }).where(eq(S.jobs.job_id, job.job_id)).run();
  },
});
defineJobKind("t_rows", { rows: true, run: async () => {} });
defineJobKind("t_rows_too", { rows: true, run: async () => {} });
let readerWaits: Array<() => void> = [];
defineJobKind("t_rows_writer", {
  rows: true,
  run: async ({ db, job }) => {
    await new Promise<void>((resolve) => readerWaits.push(resolve));
    stillHoldsRows(db);
    db.insert(S.requirements).values({ rfp_id: job.rfp_id!, ordinal: 9, source_label: "9", category: "security", requirement_text: "late", normalized_requirement: "late" }).run();
  },
});

const row = (db: Db, id: string) => db.select().from(S.jobs).where(eq(S.jobs.job_id, id)).get()!;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

function seed(state = "drafting") {
  const db = openDb(":memory:");
  const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "R", issuer_name: "I", lifecycle_state: state as never }).returning().get();
  for (const i of [0, 1, 2]) {
    db.insert(S.requirements).values({ rfp_id: rfp.rfp_id, ordinal: i, source_label: `1.0${i}`, category: "security", requirement_text: `q${i}`, normalized_requirement: `q${i}` }).run();
  }
  return { db, rfp };
}

describe("the job queue", () => {
  it("claims a queued row once, oldest first, and only when its wait is over", () => {
    const { db } = seed();
    const later = db.insert(S.jobs).values({ kind: "t_once", correlation_id: "b", status: "queued", run_after: new Date(Date.now() + 60_000).toISOString(), created_at: ago(2_000) }).returning().get();
    const first = db.insert(S.jobs).values({ kind: "t_once", correlation_id: "a", status: "queued", created_at: ago(1_000) }).returning().get();
    db.insert(S.jobs).values({ kind: "unknown_kind", correlation_id: "c", status: "queued", created_at: ago(3_000) }).run();

    const claimed = claimNext(db, ["t_once"])!;
    expect(claimed.job_id).toBe(first.job_id);
    expect(claimed).toMatchObject({ status: "running", attempts: 1 });
    expect(claimed.heartbeat_at).toBeTruthy();
    // Claimed once: the next claim doesn't see it, and the delayed row waits.
    expect(claimNext(db, ["t_once"])).toBeUndefined();
    expect(claimNext(db, ["t_once"], { now: new Date(Date.now() + 61_000) })!.job_id).toBe(later.job_id);
  });

  it("runs no more of a kind than its limit and still starts other kinds meanwhile", async () => {
    const { db } = seed();
    heldRuns = [];
    const make = () => enqueue(db, { kind: "t_limited", rfp_id: null, correlation_id: "l", progress_message: "Working" });
    const [a, b, c, d] = [make(), make(), make(), make()];
    const state = (id: string) => row(db, id).status;
    expect([a, b, c, d].map((j) => state(j.job_id))).toEqual(["running", "running", "queued", "queued"]);
    // Another kind isn't held up behind the waiting rows.
    const other = enqueue(db, { kind: "t_ok", rfp_id: null, correlation_id: "o", progress_message: "Working" });
    expect(other.status).toBe("running");
    // A finished run frees one place, and the oldest waiting row takes it.
    await vi.waitFor(() => expect(heldRuns.length).toBe(2));
    heldRuns.shift()!();
    await new Promise((r) => setTimeout(r, 20));
    expect([a, b, c, d].map((j) => state(j.job_id)).filter((x) => x === "running").length).toBe(2);
    expect(state(c.job_id)).toBe("running");
    expect(state(d.job_id)).toBe("queued");
    for (let i = 0; i < 4; i++) {
      await vi.waitFor(() => expect(heldRuns.length).toBeGreaterThan(0), { timeout: 500 }).catch(() => {});
      while (heldRuns.length) heldRuns.shift()!();
    }
    await drain(db);
  });

  it("leaves rows made before the worker started alone when told to (RECOVER_JOBS=off)", () => {
    const { db } = seed();
    db.insert(S.jobs).values({ kind: "t_once", correlation_id: "a", status: "queued", created_at: ago(60_000) }).run();
    expect(claimNext(db, ["t_once"], { since: ago(1_000) })).toBeUndefined();
    expect(claimNext(db, ["t_once"])).toBeDefined();
  });

  it("starts a run at once when there's room, and records its end", async () => {
    const { db } = seed();
    const job = enqueue(db, { kind: "t_ok", rfp_id: null, correlation_id: "c", progress_message: "Working" });
    expect(job.status).toBe("running");
    await drain(db);
    expect(row(db, job.job_id)).toMatchObject({ status: "succeeded", attempts: 1 });
  });

  it("closes a run that ends without saying how", async () => {
    const { db } = seed();
    const job = enqueue(db, { kind: "t_once", rfp_id: null, correlation_id: "c", progress_message: "Working" });
    await drain(db);
    expect(row(db, job.job_id)).toMatchObject({ status: "failed", error: "Stopped without finishing." });
  });

  it("runs a passing failure again after a wait, up to three attempts, then fails in words", async () => {
    const { db } = seed();
    const job = enqueue(db, { kind: "t_flaky", rfp_id: null, correlation_id: "c", progress_message: "Working" }, { gateway: offline });
    await drain(db);
    let r = row(db, job.job_id);
    expect(r).toMatchObject({ status: "queued", attempts: 1, error: null });
    expect(r.progress_message).toBe("The AI service could not be reached, so nothing was run. Trying again in 30 seconds.");
    expect(Date.parse(r.run_after!) - Date.now()).toBeGreaterThan(25_000);

    for (let attempt = 2; attempt <= MAX_ATTEMPTS; attempt++) {
      db.update(S.jobs).set({ run_after: ago(1) }).where(eq(S.jobs.job_id, job.job_id)).run();
      startWorker(db, offline, { recover: false });
      await drain(db);
      r = row(db, job.job_id);
      expect(r.attempts).toBe(attempt);
    }
    expect(r.status).toBe("failed");
    expect(r.error).toBe("The AI service could not be reached, so nothing was run. Try again in a minute.");
  });

  it("doesn't repeat a failure a wait won't fix", async () => {
    const { db } = seed();
    const job = enqueue(db, { kind: "t_broken", rfp_id: null, correlation_id: "c", progress_message: "Working" });
    await drain(db);
    expect(row(db, job.job_id)).toMatchObject({ status: "failed", attempts: 1, error: "The package has no text." });
    expect(isPassingFailure("The AI took too long to answer, so nothing was saved. Try again.")).toBe(true);
    expect(isPassingFailure("The AI service did not answer, so nothing was saved. Try again in a minute.")).toBe(true);
    // Rows failed before 10-29 hold the contracted sentence.
    expect(isPassingFailure("The AI service didn't answer, so nothing was saved. Try again in a minute.")).toBe(true);
    expect(isPassingFailure("The AI service couldn't be reached, so nothing was run. Try again in a minute.")).toBe(true);
    expect(isPassingFailure("The AI spend limit for this site has been reached, so nothing was run.")).toBe(false);
  });

  it("never starts a run stopped while it waited", async () => {
    const { db } = seed();
    const job = db.insert(S.jobs).values({ kind: "t_ok", correlation_id: "c", status: "cancelled" }).returning().get();
    expect(claimNext(db, ["t_ok"])).toBeUndefined();
    expect(row(db, job.job_id).status).toBe("cancelled");
  });

  it("puts a run whose heartbeat went quiet back in line when its kind can resume it, and closes the rest", () => {
    const { db } = seed();
    const quiet = ago(STALE_MS + 60_000);
    const resumable = db.insert(S.jobs).values({ kind: "t_flaky", correlation_id: "a", status: "running", attempts: 1, heartbeat_at: quiet, payload: { n: 1 } }).returning().get();
    const once = db.insert(S.jobs).values({ kind: "t_once", correlation_id: "b", status: "running", attempts: 1, heartbeat_at: quiet }).returning().get();
    const spent = db.insert(S.jobs).values({ kind: "t_flaky", correlation_id: "c", status: "running", attempts: MAX_ATTEMPTS, heartbeat_at: quiet }).returning().get();
    const live = db.insert(S.jobs).values({ kind: "t_once", correlation_id: "d", status: "running", attempts: 1, heartbeat_at: ago(1_000) }).returning().get();
    const mine = db.insert(S.jobs).values({ kind: "t_once", correlation_id: "e", status: "running", attempts: 1, heartbeat_at: quiet }).returning().get();

    const r = interruptStale(db, ago(STALE_MS), { exclude: new Set([mine.job_id]) });
    expect(r.resumed.map((x) => x.job_id)).toEqual([resumable.job_id]);
    expect(r.closed).toBe(2);
    expect(row(db, resumable.job_id)).toMatchObject({ status: "queued", payload: { n: 1 }, progress_message: `${RESTARTED} It started again without a person.` });
    expect(row(db, once.job_id)).toMatchObject({ status: "failed", error: `${RESTARTED} Run it again.` });
    // A run that already used its attempts isn't tried a fourth time.
    expect(row(db, spent.job_id).status).toBe("failed");
    expect(row(db, live.job_id).status).toBe("running");
    expect(row(db, mine.job_id).status).toBe("running");
  });

  it("with `since`, leaves alone runs last seen before the worker started", () => {
    const { db } = seed();
    const old = db.insert(S.jobs).values({ kind: "t_once", correlation_id: "a", status: "running", heartbeat_at: ago(STALE_MS * 3) }).returning().get();
    expect(interruptStale(db, ago(STALE_MS), { since: ago(STALE_MS * 2) })).toEqual({ closed: 0, resumed: [] });
    expect(row(db, old.job_id).status).toBe("running");
  });

  it("at start-up picks an interrupted drafting run back up for what it had left", async () => {
    const { db, rfp } = seed();
    expect(draftsLeft({ payload: { queued: 10 }, progress: 0.3 })).toBe(7);
    const old = db
      .insert(S.jobs)
      .values({ kind: "drafting", rfp_id: rfp.rfp_id, correlation_id: "c", status: "running", attempts: 1, progress: 1 / 3, payload: { queued: 3, autopilot: true }, heartbeat_at: ago(60_000) })
      .returning()
      .get();
    const r = startWorker(db, offline, { recover: true });
    expect(r.resumed.map((x) => x.job_id)).toEqual([old.job_id]);
    await drain(db);
    // Same row, second attempt, capped at the two it had left. The offline gateway then stops it.
    expect(row(db, old.job_id)).toMatchObject({ attempts: 2, payload: { autopilot: true, limit: 2, queued: 2 } });
  });
});

describe("the places, counted from the rows", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  const queued = (db: Db, kind: string, n = 1) => {
    for (let i = 0; i < n; i++) db.insert(S.jobs).values({ kind, correlation_id: `q${i}`, status: "queued", created_at: ago(10_000 - i) }).run();
  };
  const opened = (db: Db, kind: string) => startJob(db, { kind, rfp_id: null, correlation_id: "caller", progress_message: "Working" });

  /** Two connections to one file, as two copies of the app hold them, in WAL mode as the site runs. */
  function twoConnections(): [Db, Db] {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "queue-places-")), "rfp.sqlite");
    const a = openDb(file);
    const b = openDb(file);
    expect((a.$client.pragma("journal_mode", { simple: true }) as string).toLowerCase()).toBe("wal");
    return [a, b];
  }

  it("gives a kind with a limit of one to one claimer, whichever connection asks", () => {
    const [a, b] = twoConnections();
    queued(a, "t_one", 2);
    expect(claimNext(a, ["t_one"])).toBeDefined();
    expect(claimNext(b, ["t_one"])).toBeUndefined();
    expect(claimNext(a, ["t_one"])).toBeUndefined();
  });

  it("holds the queue's places across workers", () => {
    const [a, b] = twoConnections();
    queued(a, "t_once", CAPACITY + 1);
    const half = Math.floor(CAPACITY / 2);
    for (let i = 0; i < half; i++) expect(claimNext(a, ["t_once"])).toBeDefined();
    for (let i = half; i < CAPACITY; i++) expect(claimNext(b, ["t_once"])).toBeDefined();
    expect(claimNext(a, ["t_once"])).toBeUndefined();
    expect(claimNext(b, ["t_once"])).toBeUndefined();
  });

  it("lets a row whose worker went quiet hold no place", () => {
    const { db } = seed();
    db.insert(S.jobs).values({ kind: "t_one", correlation_id: "gone", status: "running", attempts: 1, claimed_at: ago(STALE_MS + 60_000), heartbeat_at: ago(STALE_MS + 1_000) }).run();
    queued(db, "t_one");
    expect(claimNext(db, ["t_one"])).toBeDefined();
  });

  it("counts a run a caller opened toward its kind's limit, and not toward the queue's places", () => {
    const { db } = seed();
    opened(db, "t_one");
    queued(db, "t_one");
    expect(claimNext(db, ["t_one"])).toBeUndefined();
    for (let i = 0; i < CAPACITY; i++) opened(db, "t_once");
    queued(db, "t_once");
    const claimed = claimNext(db, ["t_once"])!;
    expect(claimed.claimed_at).toBeTruthy();
    expect(row(db, opened(db, "t_once").job_id).claimed_at).toBeNull();
  });

  it("keeps a long run a caller works on inline counted and running while it vouches for it", () => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    const { db } = seed();
    const job = opened(db, "t_one");
    const stop = vouch(db, job.job_id);
    queued(db, "t_one");
    vi.advanceTimersByTime(STALE_MS * 2);
    expect(interruptStale(db, ago(STALE_MS))).toEqual({ closed: 0, resumed: [] });
    expect(row(db, job.job_id).status).toBe("running");
    expect(claimNext(db, ["t_one"])).toBeUndefined();
    // Once nobody vouches for it, it stops holding the place.
    stop();
    vi.advanceTimersByTime(STALE_MS + 1_000);
    expect(claimNext(db, ["t_one"])).toBeDefined();
  });

  it("frees the place when a passing failure puts the run back in line", async () => {
    const { db } = seed();
    const job = enqueue(db, { kind: "t_flaky", rfp_id: null, correlation_id: "f", progress_message: "Working" });
    await drain(db);
    expect(row(db, job.job_id)).toMatchObject({ status: "queued", claimed_at: null });
  });
});

describe("one read of an RFP's rows at a time (D-604)", () => {
  const rfpIn = (db: Db) => db.insert(S.rfp_opportunities).values({ rfp_name: "B", issuer_name: "I", lifecycle_state: "drafting" }).returning().get().rfp_id;
  const job = (db: Db, kind: string, rfp_id: string, status: "queued" | "running", ms: number) =>
    db.insert(S.jobs).values({ kind, rfp_id, correlation_id: kind, status, created_at: ago(ms), heartbeat_at: ago(0), claimed_at: status === "running" ? ago(0) : null }).returning().get();

  it("claims no rows read of an RFP while another runs, and takes the next RFP's meanwhile", () => {
    const { db, rfp } = seed();
    const other = rfpIn(db);
    const scan = job(db, "t_rows", rfp.rfp_id, "running", 3_000);
    const readAgain = job(db, "t_rows_too", rfp.rfp_id, "queued", 2_000);
    const elsewhere = job(db, "t_rows_too", other, "queued", 1_000);

    expect(claimNext(db, ["t_rows", "t_rows_too"])?.job_id).toBe(elsewhere.job_id);
    expect(claimNext(db, ["t_rows", "t_rows_too"])).toBeUndefined();
    db.update(S.jobs).set({ status: "succeeded" }).where(eq(S.jobs.job_id, scan.job_id)).run();
    expect(claimNext(db, ["t_rows", "t_rows_too"])?.job_id).toBe(readAgain.job_id);
  });

  it("lets other work on the RFP run beside its rows read", () => {
    const { db, rfp } = seed();
    job(db, "t_rows", rfp.rfp_id, "running", 2_000);
    const other = job(db, "t_once", rfp.rfp_id, "queued", 1_000);
    expect(claimNext(db, ["t_rows", "t_once"])?.job_id).toBe(other.job_id);
  });

  it("stops a stalled read that lost the rows before it writes", async () => {
    const { db, rfp } = seed();
    readerWaits = [];
    const run = enqueue(db, { kind: "t_rows_writer", rfp_id: rfp.rfp_id, correlation_id: "r", progress_message: "Reading" }, { gateway: offline });
    await vi.waitFor(() => expect(readerWaits.length).toBe(1));
    expect(row(db, run.job_id).status).toBe("running");
    db.update(S.jobs).set({ heartbeat_at: ago(STALE_MS + 1_000) }).where(eq(S.jobs.job_id, run.job_id)).run();
    interruptStale(db, ago(STALE_MS));
    expect(row(db, run.job_id).status).not.toBe("running");
    readerWaits.forEach((go) => go());
    await drain(db);
    expect(db.select().from(S.requirements).all().some((r) => r.requirement_text === "late")).toBe(false);
  });

  it("frees the rows of a read whose process is gone, even for a worker that leaves older rows alone", () => {
    const { db, rfp } = seed();
    const gone = job(db, "t_rows", rfp.rfp_id, "running", 60 * 60_000);
    db.update(S.jobs).set({ heartbeat_at: ago(60 * 60_000) }).where(eq(S.jobs.job_id, gone.job_id)).run();
    const readAgain = job(db, "t_rows_too", rfp.rfp_id, "queued", 1_000);
    interruptStale(db, ago(STALE_MS), { since: ago(10 * 60_000) });
    expect(row(db, gone.job_id).status).not.toBe("running");
    expect(claimNext(db, ["t_rows_too"])?.job_id).toBe(readAgain.job_id);
  });
});

describe("a worker whose database is closed", () => {
  it("stops ticking instead of failing on the closed database every tick", () => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    const errors = vi.spyOn(log, "error").mockImplementation(() => {});
    const { db } = seed();
    startWorker(db, offline, { recover: false });
    db.$client.close();
    vi.advanceTimersByTime(STALE_MS * 2);
    expect(errors.mock.calls.filter(([area]) => area === "queue")).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
    errors.mockRestore();
    vi.useRealTimers();
  });
});

describe("who a run acts for", () => {
  it("never starts a run for a person whose account was turned off after they pressed it (D-609)", async () => {
    const { db } = seed();
    const dana = db.insert(S.people).values({ name: "Dana Ford" }).returning().get();
    const lee = db.insert(S.people).values({ name: "Lee Off" }).returning().get();
    db.insert(S.accounts).values([
      { person_id: dana.person_id, actor_id: "dana.ford", role: "writer" },
      { person_id: lee.person_id, actor_id: "lee.off", role: "writer" },
    ]).run();
    // Runs waiting in line, as after a restart or behind a full queue.
    const queued = (correlation_id: string, payload: Record<string, unknown>) => db.insert(S.jobs).values({ kind: "t_for", correlation_id, status: "queued", payload }).returning().get();
    const theirs = queued("a", { actor_id: "lee.off" });
    const hers = queued("b", { actor_id: "dana.ford" });
    // A step Signet starts on its own names no person, and a name with no account is not a reason to stop.
    const signets = queued("c", { actor_id: "chain.reread" });
    const nobodys = queued("d", {});
    // Lee is turned off while the run waits in line.
    db.update(S.accounts).set({ turned_off_at: new Date().toISOString() }).where(eq(S.accounts.actor_id, "lee.off")).run();
    startedFor.length = 0;

    startWorker(db, offline, { recover: false });
    await drain(db);

    expect(startedFor.sort()).toEqual(["chain.reread", "dana.ford", "nobody"]);
    expect(row(db, theirs.job_id)).toMatchObject({ status: "failed", error: "Nothing more was done: the person who started this cannot sign in any more. Someone who can should start it again." });
    for (const j of [hers, signets, nobodys]) expect(row(db, j.job_id).status).toBe("succeeded");
  });
});
