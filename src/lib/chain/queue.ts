import { backgroundRunFailed, backgroundRunWorked } from "@/lib/shell/background-health";
import { log } from "@/lib/log/logger";
import { and, asc, eq, gte, inArray, isNull, lt, lte, notInArray, or, sql } from "drizzle-orm";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import { plainError } from "@/lib/ai-gateway/plain-error";
import { chargeOfPayload, chargeTo } from "@/lib/domain/charge";
import type { Db } from "@/lib/domain/db";
import type { Tx } from "@/lib/domain/tx";
import { jobs } from "@/lib/domain/schema";
import { jobStopped } from "@/lib/actions/principal";
import { holdingRows, outsideRows, RowsLeaseLost } from "./rows-lease";
import { failJobIfOpen, STALE_MS, type JobRow } from "@/lib/extract/jobs";

/**
 * One small durable queue for every background run. A run is a `jobs` row first
 * (kind, payload, status) and a promise second. A worker loop claims queued rows, runs them a few
 * at a time, vouches for each with a heartbeat while it runs, and decides what happens when one
 * ends. The places (`CAPACITY`, a kind's `limit`) are counted from the rows themselves, in the same
 * transaction as the claim, so every worker on the database shares them: one process can hold
 * several copies of this module (pages, API routes, start-up), each with its own worker.
 * When a run ends:
 * - a passing failure (the AI service didn't answer, took too long, couldn't be reached) runs
 *   again after a short wait, up to three attempts in all;
 * - a run whose heartbeat went quiet (the site restarted, or the process holding it died) is
 *   picked up again when its kind can resume it, and otherwise closed with a sentence saying to
 *   run it again.
 * Each kind says how to run from its row and whether it can run again (`again`), so a row is
 * enough to finish the work after a restart. Stop still works the way it did: it marks the row
 * cancelled, a queued row is never claimed, and a running one ends at its next check.
 */

export interface JobContext {
  db: Db;
  gateway: AiGateway;
  job: JobRow;
  /** What the caller handed `enqueue` for this run only (a test's stand-ins). Gone after a restart. */
  deps?: unknown;
}

export interface JobKind {
  /** Runs the job to its end. It writes its own progress and closing status; throwing fails it. */
  run(ctx: JobContext): Promise<void>;
  /**
   * The payload to run it with again, after a passing failure or an interruption, or null when
   * it shouldn't (its result is already there, or nothing is left). Without it the kind never
   * runs twice: paid work a person started is closed, not repeated.
   */
  again?(db: Db, job: JobRow): Record<string, unknown> | null;
  /**
   * The most runs of this kind going at once on the database, so a heavy kind can't take every
   * place. Runs a caller opened itself (`startJob`) count toward it too.
   */
  limit?: number;
  /** D-604: it writes its RFP's requirement rows, so it runs only while no other such job of the RFP runs. */
  rows?: true;
  /** At start-up with recovery on: puts in line what a restart left without a run (D-604). Never throws to the caller. */
  recover?(db: Db): void;
}

const KINDS = new Map<string, JobKind>();

/** Each module that runs in the background says how, once, at load. */
export function defineJobKind(kind: string, def: JobKind): void {
  KINDS.set(kind, def);
}

export const MAX_ATTEMPTS = 3;
/** The wait before the second and third attempt. */
const BACKOFF_MS = [30_000, 120_000] as const;
/**
 * Runs the queue claims at once on the database. The rest wait their turn as queued rows. Runs a
 * caller opened itself (`startJob`) take none of these places.
 */
export const CAPACITY = 6;
const TICK_MS = 15_000;
/** A running row nobody has vouched for in this long lost its worker, and holds no place or lock. */
export { STALE_MS };

export const RESTARTED = "The site restarted while this ran.";

/** Runs too small to name in the job tray or the RFPs list: the checks on one answer, which the answer shows itself, and a picture's read (D-234). */
export const QUIET_KINDS: readonly string[] = ["checks", "picture_read"];

const iso = (t: number | Date = Date.now()) => new Date(t).toISOString();
const get = (db: Db, job_id: string) => db.select().from(jobs).where(eq(jobs.job_id, job_id)).get();

/** Failures a minute's wait may fix. They match the sentences `plainError` gives them, and the older contracted ones rows made before 10-29 still hold. */
const PASSING = /^The AI (service (?:did not|didn't) answer|took too long to answer|service (?:could not|couldn't) be reached)/;
export const isPassingFailure = (message: string | null | undefined): boolean => !!message && PASSING.test(message);

/** "The AI service did not answer, so nothing was saved. Trying again in 30 seconds." */
function retryLine(message: string, delay: number): string {
  const first = message.split(/(?<=\.)\s/)[0];
  return `${first} Trying again in ${delay >= 60_000 ? `${Math.round(delay / 60_000)} ${delay >= 120_000 ? "minutes" : "minute"}` : `${Math.round(delay / 1000)} seconds`}.`;
}

const seenAt = sql<string>`coalesce(${jobs.heartbeat_at}, ${jobs.started_at}, ${jobs.created_at})`;

/**
 * The runs going now on the database: how many the queue claimed, and how many of each kind.
 * A row nobody vouched for in `STALE_MS` lost its worker and isn't counted.
 */
function going(db: Db | Tx, now: Date): { claimed: number; byKind: Map<string, number> } {
  const rows = db
    .select({ kind: jobs.kind, n: sql<number>`count(*)`, claimed: sql<number>`count(${jobs.claimed_at})` })
    .from(jobs)
    .where(and(eq(jobs.status, "running"), gte(seenAt, iso(now.getTime() - STALE_MS))))
    .groupBy(jobs.kind)
    .all();
  return { claimed: rows.reduce((sum, r) => sum + r.claimed, 0), byKind: new Map(rows.map((r) => [r.kind, r.n])) };
}

const ROWS_KINDS = () => [...KINDS].filter(([, k]) => k.rows).map(([kind]) => kind);

/** D-604: the RFPs whose requirement rows a running job writes now. The running row is the lock. */
function readingRfps(db: Db | Tx): string[] {
  const kinds = ROWS_KINDS();
  if (!kinds.length) return [];
  return db
    .selectDistinct({ rfp_id: jobs.rfp_id })
    .from(jobs)
    .where(and(eq(jobs.status, "running"), inArray(jobs.kind, kinds)))
    .all()
    .flatMap((r) => (r.rfp_id ? [r.rfp_id] : []));
}

/**
 * Takes the oldest queued row whose wait is over, of a kind this worker knows that has room under
 * its own limit, and marks it running. The count and the claim are one IMMEDIATE transaction, so
 * two workers can neither take the same row nor both take the last place. Nothing inside awaits.
 * `since` keeps a worker to rows made after it started (RECOVER_JOBS=off).
 */
export function claimNext(db: Db, kinds: readonly string[], opts: { now?: Date; since?: string | null } = {}): JobRow | undefined {
  if (!kinds.length) return undefined;
  const at = opts.now ?? new Date();
  const now = iso(at);
  return db.transaction(
    (tx) => {
      const { claimed, byKind } = going(tx, at);
      if (claimed >= CAPACITY) return undefined;
      // A kind that has all its runs going waits its turn without holding up the rest.
      const open = kinds.filter((k) => {
        const limit = KINDS.get(k)?.limit;
        return limit === undefined || (byKind.get(k) ?? 0) < limit;
      });
      if (!open.length) return undefined;
      const reading = readingRfps(tx);
      const next = tx
        .select({ id: jobs.job_id })
        .from(jobs)
        .where(
          and(
            eq(jobs.status, "queued"),
            inArray(jobs.kind, open),
            or(isNull(jobs.run_after), lte(jobs.run_after, now)),
            opts.since ? gte(jobs.created_at, opts.since) : undefined,
            reading.length ? or(notInArray(jobs.kind, ROWS_KINDS()), isNull(jobs.rfp_id), notInArray(jobs.rfp_id, reading)) : undefined,
          ),
        )
        .orderBy(asc(jobs.created_at))
        .limit(1);
      return tx
        .update(jobs)
        .set({ status: "running", attempts: sql`${jobs.attempts} + 1`, started_at: sql`coalesce(${jobs.started_at}, ${now})`, heartbeat_at: now, claimed_at: now, run_after: null })
        .where(and(inArray(jobs.job_id, next), eq(jobs.status, "queued")))
        .returning()
        .get();
    },
    { behavior: "immediate" },
  );
}

/** Puts a row back in line to run again after `delay`. A row stopped or finished meanwhile stays as it is. */
function requeue(db: Db, job: JobRow, payload: Record<string, unknown>, delay: number, message: string): boolean {
  const r = db
    .update(jobs)
    .set({ status: "queued", payload, run_after: iso(Date.now() + delay), error: null, finished_at: null, progress_message: message, heartbeat_at: iso(), claimed_at: null })
    .where(and(eq(jobs.job_id, job.job_id), inArray(jobs.status, ["running", "failed"])))
    .run();
  return r.changes > 0;
}

function againPayload(db: Db, job: JobRow): Record<string, unknown> | null {
  const def = KINDS.get(job.kind);
  if (!def?.again) return null;
  try {
    return def.again(db, job);
  } catch (err) {
    log.error("queue", "retry check failed", { job_id: job.job_id, err });
    return null;
  }
}

export interface Recovery {
  closed: number;
  resumed: Array<{ kind: string; rfp_id: string | null; job_id: string }>;
}

/**
 * Running rows nobody has vouched for since `before`: the process running them is gone. A kind
 * that can resume goes back in line (at most three attempts in all); anything else is closed with
 * a sentence saying to run it again. `since` leaves alone rows last seen before it, except a rows read's (D-604):
 * its running row locks the RFP's rows, so it is always swept, or a read a person puts in line would wait for good.
 */
export function interruptStale(db: Db, before: string, opts: { exclude?: ReadonlySet<string>; since?: string | null } = {}): Recovery {
  const rows = db
    .select()
    .from(jobs)
    .where(and(eq(jobs.status, "running"), lt(seenAt, before), opts.since ? or(gte(seenAt, opts.since), inArray(jobs.kind, ROWS_KINDS())) : undefined))
    .all()
    .filter((j) => !opts.exclude?.has(j.job_id));
  const out: Recovery = { closed: 0, resumed: [] };
  for (const job of rows) {
    const payload = job.attempts < MAX_ATTEMPTS ? againPayload(db, job) : null;
    if (payload && requeue(db, job, payload, 0, `${RESTARTED} It started again without a person.`)) {
      out.resumed.push({ kind: job.kind, rfp_id: job.rfp_id, job_id: job.job_id });
      continue;
    }
    const message = `${RESTARTED} Run it again.`;
    db.update(jobs)
      .set({ status: "failed", error: message, progress_message: message, finished_at: iso() })
      .where(and(eq(jobs.job_id, job.job_id), eq(jobs.status, "running")))
      .run();
    out.closed++;
  }
  return out;
}

interface Worker {
  db: Db;
  gateway: AiGateway | null;
  since: string | null;
  active: Map<string, Promise<void>>;
  /** Per-run stand-ins handed to `enqueue`, kept until the run is over for good. */
  local: Map<string, { gateway?: AiGateway; deps?: unknown }>;
  timer: ReturnType<typeof setInterval> | null;
}

const workers = new WeakMap<Db, Worker>();

const recoveryOff = () => process.env.RECOVER_JOBS === "off";

function workerFor(db: Db): Worker {
  let w = workers.get(db);
  if (!w) {
    // RECOVER_JOBS=off: a worker leaves rows from before it started alone, as the boot recovery would.
    w = { db, gateway: null, since: recoveryOff() ? iso() : null, active: new Map(), local: new Map(), timer: null };
    workers.set(db, w);
    const worker = w;
    w.timer = setInterval(() => safeTick(worker), TICK_MS);
    w.timer.unref?.();
  }
  return w;
}

function stopWorker(w: Worker): void {
  if (w.timer) clearInterval(w.timer);
  w.timer = null;
  workers.delete(w.db);
}

const liveGateway = async (): Promise<AiGateway> => (await import("@/lib/ai-gateway/index")).gateway;

/** Vouches for the rows this worker runs, sweeps the ones nobody vouches for, and starts what fits. */
function tick(w: Worker): void {
  const now = iso();
  if (w.active.size) w.db.update(jobs).set({ heartbeat_at: now }).where(and(inArray(jobs.job_id, [...w.active.keys()]), eq(jobs.status, "running"))).run();
  // Rows waiting their turn are vouched for too, so a long wait doesn't read as a dead run.
  const kinds = [...KINDS.keys()];
  if (kinds.length) w.db.update(jobs).set({ heartbeat_at: now }).where(and(eq(jobs.status, "queued"), inArray(jobs.kind, kinds), w.since ? gte(jobs.created_at, w.since) : undefined)).run();
  interruptStale(w.db, iso(Date.now() - STALE_MS), { exclude: new Set(w.active.keys()), since: w.since });
  // Each claim fills a place, so this ends when the places or the queued rows run out.
  for (;;) {
    const job = claimNext(w.db, kinds, { since: w.since });
    if (!job) break;
    // D-609: a run whose person was turned off after they pressed it closes in words and never starts.
    const stopped = jobStopped(w.db, job);
    if (stopped) {
      failJobIfOpen(w.db, job.job_id, stopped.message);
      w.local.delete(job.job_id);
      continue;
    }
    const def = KINDS.get(job.kind)!;
    const local = w.local.get(job.job_id);
    launch(w, job.job_id, async () => {
      const gateway = local?.gateway ?? w.gateway ?? (await liveGateway());
      const run = () => def.run({ db: w.db, gateway, job, deps: local?.deps });
      await (def.rows && job.claimed_at ? holdingRows({ job_id: job.job_id, claimed_at: job.claimed_at }, run) : outsideRows(run));
    });
  }
}

function safeTick(w: Worker): void {
  // A closed database (an eval's or a test's, done with) has nothing left to run: the worker ends with it.
  if (!w.db.$client.open) return stopWorker(w);
  try {
    tick(w);
    backgroundRunWorked(w.db, "job_queue");
  } catch (err) {
    log.error("queue", "tick failed", { err });
    backgroundRunFailed(w.db, "job_queue", err);
  }
}

function launch(w: Worker, job_id: string, work: () => Promise<unknown>): void {
  // D-182: a run is charged to whoever its row names, else the system, never to whatever act
  // happened to start the worker's tick.
  const charge = chargeOfPayload(get(w.db, job_id)?.payload);
  const done = chargeTo(charge, async () => {
    let failure: string | null = null;
    try {
      await work();
    } catch (err) {
      // D-604: the row is no longer this run's; the queue already put it back in line (a later run of it may have
      // claimed it here already, with these stand-ins) or closed it.
      if (err instanceof RowsLeaseLost) {
        const now = get(w.db, job_id)?.status;
        if (now !== "queued" && now !== "running") w.local.delete(job_id);
        return;
      }
      failure = plainError(err);
    }
    try {
      settle(w, job_id, failure);
    } catch (err) {
      log.error("queue", "finish failed", { job_id, err });
    }
  }).finally(() => {
    // A run that lost its rows can end after a later run of the same row started here: that one's entry stays.
    if (w.active.get(job_id) === done) w.active.delete(job_id);
    // The next queued run starts as soon as there's room.
    setImmediate(() => safeTick(w));
  });
  w.active.set(job_id, done);
}

/** After a run returns or throws: done, or back in line after a passing failure, or failed in words. */
function settle(w: Worker, job_id: string, thrown: string | null): void {
  const job = get(w.db, job_id);
  if (!job) return;
  const message = thrown ?? (job.status === "failed" ? (job.error ?? job.progress_message) : null);
  if ((job.status === "running" || job.status === "failed") && isPassingFailure(message) && job.attempts < MAX_ATTEMPTS) {
    const payload = againPayload(w.db, job);
    const delay = BACKOFF_MS[Math.min(job.attempts, BACKOFF_MS.length) - 1];
    if (payload && requeue(w.db, job, payload, delay, retryLine(message!, delay))) return;
  }
  w.local.delete(job_id);
  failJobIfOpen(w.db, job_id, thrown ?? "Stopped without finishing.");
}

/**
 * Puts a run in line and returns its row. When there's room it starts at once, in this call,
 * the way a detached run always did; otherwise it waits its turn. `local` carries what only
 * this process has (a test's stand-in gateway): a run picked up after a restart uses the site's.
 */
export function enqueue(
  database: Db,
  values: { kind: string; rfp_id: string | null; correlation_id: string; progress_message: string; payload?: Record<string, unknown> },
  local?: { gateway?: AiGateway; deps?: unknown },
): JobRow {
  if (!KINDS.has(values.kind)) throw new Error(`No background kind "${values.kind}".`);
  const w = workerFor(database);
  const job = database
    .insert(jobs)
    .values({ ...values, payload: values.payload ?? {}, status: "queued", progress: 0, heartbeat_at: iso() })
    .returning()
    .get();
  if (local) w.local.set(job.job_id, local);
  safeTick(w);
  return get(database, job.job_id) ?? job;
}

/**
 * D-604: opens a running row for a rows read a caller runs inline (`startJob`), only while no other read of the
 * RFP's rows runs. Only scripts run a rows read inline; a person's read goes through the queue and waits its turn.
 * Its `claimed_at` is its claim for the fence (`stillHoldsRows`), so it also takes one of the queue's places while it runs.
 */
export function startRowsJob(database: Db, values: { kind: string; rfp_id: string; correlation_id: string; progress_message: string }): JobRow {
  return database.transaction(
    (tx) => {
      if (readingRfps(tx).includes(values.rfp_id)) throw new Error("Another read of this RFP's requirements is running. Run this again when it finishes.");
      const at = iso();
      return tx.insert(jobs).values({ ...values, status: "running", progress: 0, attempts: 1, started_at: at, heartbeat_at: at, claimed_at: at }).returning().get();
    },
    { behavior: "immediate" },
  );
}

/**
 * D-604: puts a run of this kind for this RFP in line unless one already waits there. The check and the insert are
 * one IMMEDIATE transaction, so two callers at once queue it once. Returns the new row, or null.
 */
export function enqueueOnce(database: Db, values: { kind: string; rfp_id: string; correlation_id: string; progress_message: string; payload?: Record<string, unknown> }): JobRow | null {
  if (!KINDS.has(values.kind)) throw new Error(`No background kind "${values.kind}".`);
  const job = database.transaction(
    (tx) => {
      const waiting = tx.select({ id: jobs.job_id }).from(jobs).where(and(eq(jobs.kind, values.kind), eq(jobs.rfp_id, values.rfp_id), eq(jobs.status, "queued"))).get();
      if (waiting) return null;
      return tx.insert(jobs).values({ ...values, payload: values.payload ?? {}, status: "queued", progress: 0, heartbeat_at: iso() }).returning().get();
    },
    { behavior: "immediate" },
  );
  if (!job) return null;
  safeTick(workerFor(database));
  return get(database, job.job_id) ?? job;
}

/**
 * For a caller that opened its own running row (`startJob`) and hands over the work: the worker
 * vouches for it and settles it like any other run, and a passing failure runs again through its
 * kind.
 */
export function track(database: Db, job_id: string, work: () => Promise<unknown>): void {
  launch(workerFor(database), job_id, work);
}

/**
 * For a caller that opened its own running row (`startJob`) and works on it inline, without
 * `track`: vouches for the row every tick until the returned stop is called, so no worker reads a
 * long run as lost while it still holds its kind's place. Call the stop in a `finally`.
 */
export function vouch(database: Db, job_id: string): () => void {
  const beat = () => {
    try {
      database.update(jobs).set({ heartbeat_at: iso() }).where(and(eq(jobs.job_id, job_id), eq(jobs.status, "running"))).run();
    } catch (err) {
      log.error("queue", "heartbeat failed", { job_id, err });
    }
  };
  const timer = setInterval(beat, TICK_MS);
  timer.unref?.();
  return () => clearInterval(timer);
}

/**
 * Called once at start-up. With `recover`, closes or picks up the runs the last process left
 * open, then starts the loop, which also takes the rows still waiting in line.
 */
export function startWorker(database: Db, gateway: AiGateway, opts: { recover: boolean; bootAt?: Date }): Recovery {
  const w = workerFor(database);
  w.gateway = gateway;
  const r = opts.recover ? interruptStale(database, iso(opts.bootAt ?? new Date()), { exclude: new Set(w.active.keys()) }) : { closed: 0, resumed: [] };
  if (opts.recover)
    for (const [kind, def] of KINDS)
      try {
        def.recover?.(database);
      } catch (err) {
        log.error("queue", "recovery failed", { kind, err });
      }
  tick(w);
  return r;
}

/** Waits for this process's runs on `database` to end, retries aside. Tests use it. */
export async function drain(database: Db): Promise<void> {
  const w = workers.get(database);
  while (w?.active.size) await Promise.allSettled([...w.active.values()]);
}
