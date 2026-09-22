import { costByProvider, costForRfp } from "@/lib/ai-gateway/cost";
import type { Db } from "@/lib/domain/db";

export interface CostSummary {
  total_usd: number;
  by_provider: Record<string, number>;
}

/** Spend so far, from ai_runs. Zeros until a run is recorded. */
export async function costSummary(db?: Db): Promise<CostSummary> {
  const by_provider = await costByProvider(db);
  const total_usd = Object.values(by_provider).reduce((a, b) => a + b, 0);
  return { total_usd, by_provider };
}

export { costForRfp };

export function formatUsd(usd: number): string {
  return usd === 0 ? "$0.00" : `$${usd.toFixed(usd < 1 ? 4 : 2)}`;
}
