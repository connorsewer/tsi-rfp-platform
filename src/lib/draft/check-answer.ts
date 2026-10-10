import { and, eq, inArray, sql } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import type { ChargeFields } from "@/lib/domain/charge";
import { jobs, response_items } from "@/lib/domain/schema";
import { defineJobKind, enqueue } from "@/lib/chain/queue";
import { withExpiry } from "@/lib/extract/jobs";
import { runGovernance, type GovernanceRunResult } from "@/lib/governance/run";
import { checkCitations, type CitationCheckResult } from "./citation-check";
import { readContractPosition } from "@/lib/write/contract-positions";

/**
 * AI plan phase 1 (Connor, 2026-09-24: "checks running automatically after each draft and edit").
 * Every check on one version, in order: each sentence against its sources (with coverage, freshness
 * and the commits-TSI read), then numbers, certifications and promises. Governance runs second so
 * its "checked" event means the whole set ran on these words.
 */
export async function checkAnswer(
  db: Db,
  gateway: AiGateway,
  response_item_id: string,
  correlation_id: string,
): Promise<{ citations: CitationCheckResult; governance: GovernanceRunResult }> {
  const citations = await checkCitations(db, gateway, response_item_id, correlation_id);
  const governance = await runGovernance(db, gateway, response_item_id, correlation_id);
  // Jev audit step 5: an answer to a contract term gets Jev's read of its position, stored for the pages.
  await readContractPosition(db, gateway, response_item_id, correlation_id);
  return { citations, governance };
}

export const CHECKS_KIND = "checks";

const forVersion = sql<string>`json_extract(${jobs.payload}, '$.response_item_id')`;

/** Versions whose checks are waiting or running, so a page can say "checking". */
export function checkingIds(db: Db, response_item_ids?: readonly string[]): Set<string> {
  if (response_item_ids && !response_item_ids.length) return new Set();
  const rows = db
    .select()
    .from(jobs)
    .where(and(eq(jobs.kind, CHECKS_KIND), inArray(jobs.status, ["queued", "running"]), response_item_ids ? inArray(forVersion, [...response_item_ids]) : undefined))
    .all();
  return new Set(rows.filter((j) => withExpiry(j)?.status !== "failed").map((j) => (j.payload as { response_item_id: string }).response_item_id));
}

export const isChecking = (db: Db, response_item_id: string) => checkingIds(db, [response_item_id]).has(response_item_id);

/**
 * Starts the checks on a version a person just wrote and returns at once: saving never waits on
 * the judge. AI plan 2.6: the run is a queued row, so a restart picks it back up (the judge's
 * reads are cached, so a second pass costs little) and a passing failure tries again. A failure
 * that stays leaves the version unchecked, which blocks approval, so nothing unchecked can slip
 * through; Run checks tries again. The Write page and Today re-read on their own while
 * `isChecking` is true (audit D-03).
 *
 * D-182 (WO-ask S2e-2): the checks after a person's draft, restore, copy or Run checks are theirs,
 * with `charge` from `chargedToStarter`, so the reads count against their week and Undo this turn
 * waits for them. Over their allowance, each read that can't run marks its sentence "Not checked",
 * so the version never reads as clean. Every other caller leaves the checks the system's.
 */
export function checkInBackground(db: Db, gateway: AiGateway, response_item_id: string, charge?: ChargeFields): void {
  if (isChecking(db, response_item_id)) return;
  const rfp_id = db.select({ rfp_id: response_items.rfp_id }).from(response_items).where(eq(response_items.response_item_id, response_item_id)).get()?.rfp_id ?? null;
  enqueue(db, { kind: CHECKS_KIND, rfp_id, correlation_id: `autocheck-${response_item_id}-${Date.now()}`, progress_message: "Checking an answer", payload: { response_item_id, ...charge } }, { gateway });
}

defineJobKind(CHECKS_KIND, {
  run: async ({ db, gateway, job }) => {
    await checkAnswer(db, gateway, (job.payload as { response_item_id: string }).response_item_id, job.correlation_id);
    db.update(jobs).set({ status: "succeeded", progress: 1, progress_message: "Checked", finished_at: new Date().toISOString() }).where(eq(jobs.job_id, job.job_id)).run();
  },
  again: (_db, job) => job.payload,
});
