import { and, eq } from "drizzle-orm";
import { getPrices, getTiers } from "@/lib/ai-gateway/settings";
import { intakeClassifierTask } from "@/lib/ai-gateway/tasks/intake-classifier";
import type { Db } from "@/lib/domain/db";
import { ai_runs } from "@/lib/domain/schema";

/** A typical notice: the prompt, the message and its attachment names, and a short reading back. */
const PROMPT_TOKENS = 2_500;
const OUTPUT_TOKENS = 400;

/**
 * Audit SH-15. What reading one intake item costs, shown beside the act that spends it: the
 * average of past classifier runs, or the fast tier's price for a typical notice before any.
 */
export async function estimatedClassifyCostUsd(db: Db): Promise<number | null> {
  const runs = db
    .select({ cost: ai_runs.cost_usd })
    .from(ai_runs)
    .where(and(eq(ai_runs.task_id, intakeClassifierTask.id), eq(ai_runs.status, "ok")))
    .all()
    .filter((r) => r.cost !== null);
  if (runs.length > 0) return runs.reduce((sum, r) => sum + (r.cost ?? 0), 0) / runs.length;
  const tiers = await getTiers(db);
  const price = (await getPrices(db))[tiers[intakeClassifierTask.tier].model_id];
  if (!price) return null;
  return (PROMPT_TOKENS * price.input_per_million_usd + OUTPUT_TOKENS * price.output_per_million_usd) / 1_000_000;
}
