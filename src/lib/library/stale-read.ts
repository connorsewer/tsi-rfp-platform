import { eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import type { AiGateway, JudgeOptions, TokenUsage } from "@/lib/ai-gateway/contracts";
import { readChoice } from "@/lib/ai-gateway/judge-read";
import { content_items } from "@/lib/domain/schema";
import { mapLimit } from "@/lib/concurrency";
import { staleMonth, staleQuestion, staleText, type StaleMark } from "./staleness";

/**
 * Audit A-05. Reads library text as current or likely stale with this month's question, and
 * keeps the read on the entry when the text read is the entry's current text. The tagging pass
 * and drafting's source check both come through here, so neither pays for a read the other
 * already made this month.
 */

export interface StaleRead {
  source_id: string;
  probability: number;
  calibrated: boolean;
}

export async function readStaleness(
  db: Db,
  gateway: Pick<AiGateway, "judge">,
  sources: Array<{ source_id: string; text: string }>,
  opts: Pick<JudgeOptions, "rfp_id" | "correlation_id" | "feature">,
  now = new Date(),
): Promise<{ reads: StaleRead[]; usages: TokenUsage[] }> {
  const question = staleQuestion(now);
  const usages: TokenUsage[] = [];
  const reads = await mapLimit(sources, 4, async ({ source_id, text }): Promise<StaleRead | null> => {
    try {
      const result = await gateway.judge({ text }, [question], { ...opts, cache: true, feature: opts.feature ?? "stale_read" });
      if (!result.cached) usages.push(result.usage);
      const answer = readChoice(result, "stale");
      if (!answer) return null;
      const read = { source_id, probability: answer.probabilities.likely_stale ?? 0, calibrated: result.calibrated };
      keepOnEntry(db, source_id, text, { at: now.toISOString(), month: staleMonth(now), probability: read.probability, calibrated: read.calibrated, ai_run_id: result.ai_run_id });
      return read;
    } catch {
      // Judge unavailable. No read for this source; what stood before stands.
      return null;
    }
  });
  return { reads: reads.filter((r): r is StaleRead => r !== null), usages };
}

/** The read goes on the entry only when it read the entry's current text. */
function keepOnEntry(db: Db, content_item_id: string, text: string, read: Omit<StaleMark, "content_hash">) {
  const item = db
    .select({ title: content_items.title, body: content_items.content_text_or_reference, content_hash: content_items.content_hash, metadata: content_items.metadata })
    .from(content_items)
    .where(eq(content_items.content_item_id, content_item_id))
    .get();
  if (!item || staleText(item.title, item.body) !== text) return;
  const prev = (item.metadata as { stale_read?: StaleMark } | null)?.stale_read;
  // The same read again (a cached answer) changes nothing, and keeps its first date.
  if (prev?.content_hash === item.content_hash && prev.month === read.month && prev.probability === read.probability) return;
  const stale_read: StaleMark = { content_hash: item.content_hash, ...read };
  db.update(content_items)
    .set({ metadata: { ...((item.metadata ?? {}) as Record<string, unknown>), stale_read } })
    .where(eq(content_items.content_item_id, content_item_id))
    .run();
}
