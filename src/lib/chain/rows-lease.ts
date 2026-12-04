import { AsyncLocalStorage } from "node:async_hooks";
import { and, eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import type { Tx } from "@/lib/domain/tx";
import { jobs } from "@/lib/domain/schema";

/**
 * D-604. A rows read holds its RFP's requirement rows while its job row runs with the claim it was given. A run
 * whose worker stalled past STALE_MS can still be going after the queue gave the rows to another read, so it
 * checks its claim just before each write and stops there, writing nothing.
 */
export interface RowsLease {
  job_id: string;
  claimed_at: string;
}

export class RowsLeaseLost extends Error {
  constructor() {
    super("Another read of this RFP's requirements took over, so this read stopped without writing.");
  }
}

const lease = new AsyncLocalStorage<RowsLease>();

export const holdingRows = <T>(held: RowsLease, work: () => T): T => lease.run(held, work);

/** A run started from inside a rows read (a job it puts in line) holds no rows of its own: it must not inherit the lease. */
export const outsideRows = <T>(work: () => T): T => lease.exit(work);

/**
 * Throws `RowsLeaseLost` when the run in progress no longer holds the rows. Outside a queued rows run, nothing.
 * Call it inside the write's transaction where there is one, else with no await between it and the writes: the check
 * and the writes are then one step that no sweep in this process can come between.
 */
export function stillHoldsRows(db: Db | Tx): void {
  const held = lease.getStore();
  if (!held) return;
  const row = db.select({ id: jobs.job_id }).from(jobs).where(and(eq(jobs.job_id, held.job_id), eq(jobs.status, "running"), eq(jobs.claimed_at, held.claimed_at))).get();
  if (!row) throw new RowsLeaseLost();
}
