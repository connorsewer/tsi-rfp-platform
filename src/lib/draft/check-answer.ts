import type { Db } from "@/lib/domain/db";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import { runGovernance, type GovernanceRunResult } from "@/lib/governance/run";
import { checkCitations, type CitationCheckResult } from "./citation-check";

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
  return { citations, governance };
}

/** Versions whose checks are running in this process, so the page can say "checking". */
const running = new Set<string>();

export const isChecking = (response_item_id: string) => running.has(response_item_id);

/**
 * Starts the checks on a version a person just wrote and returns at once: saving never waits on
 * the judge. A failure is logged and leaves the version unchecked, which blocks approval, so
 * nothing unchecked can slip through; Run checks tries again. The request that started it is over
 * by the time the checks land, so `onDone` must not revalidate: the Write page and Today re-read
 * on their own while `isChecking` is true (audit D-03).
 */
export function checkInBackground(db: Db, gateway: AiGateway, response_item_id: string, onDone?: () => void): void {
  if (running.has(response_item_id)) return;
  running.add(response_item_id);
  checkAnswer(db, gateway, response_item_id, `autocheck-${response_item_id}-${Date.now()}`)
    .catch((err) => console.error("[checks]", response_item_id, err))
    .finally(() => {
      running.delete(response_item_id);
      onDone?.();
    });
}
