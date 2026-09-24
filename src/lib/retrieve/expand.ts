import { createHash } from "node:crypto";
import { and, desc, eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import { ai_runs } from "@/lib/domain/schema";
import { queryExpanderTask, type QueryExpansionOutputT } from "@/lib/ai-gateway/tasks/query-expander";

/**
 * D-080. Other words for a question, from one fast-tier call, so the word search reaches entries
 * that answer it in different vocabulary. A question asked before costs nothing: the last good
 * run for the same prompt is reused (the prompt hash is the gateway's own). When the gateway is
 * missing or the call fails, the search runs on the buyer's words alone.
 */

/** The expansion's words are at most this many characters in the search. */
const MAX_EXPANSION_CHARS = 600;

const sha256 = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

function promptHash(question: string): string {
  const { system, user } = queryExpanderTask.buildPrompt({ question });
  return sha256(`${system}\n\n${user}`);
}

function termsOf(output: unknown): string[] {
  const o = output as { result?: QueryExpansionOutputT | null } | null;
  const terms = o?.result?.status === "ok" ? (o.result.result?.terms ?? []) : [];
  return terms.map((t) => t.trim()).filter(Boolean);
}

/** The cached expansion for this question, or null when it has never run. */
export function cachedExpansion(db: Db, question: string): string[] | null {
  const row = db
    .select({ output: ai_runs.output })
    .from(ai_runs)
    .where(and(eq(ai_runs.task_id, queryExpanderTask.id), eq(ai_runs.task_version, queryExpanderTask.version), eq(ai_runs.prompt_hash, promptHash(question)), eq(ai_runs.status, "ok")))
    .orderBy(desc(ai_runs.generated_at))
    .limit(1)
    .get();
  return row ? termsOf(row.output) : null;
}

export async function expandQuery(
  db: Db,
  gateway: Partial<Pick<AiGateway, "generate">> | undefined,
  question: string,
  ctx: { rfp_id: string | null; correlation_id: string },
): Promise<string[]> {
  const q = question.trim();
  if (!q) return [];
  const cached = cachedExpansion(db, q);
  if (cached) return cached;
  if (!gateway?.generate) return [];
  try {
    const run = await gateway.generate(queryExpanderTask, { question: q }, { rfp_id: ctx.rfp_id, correlation_id: ctx.correlation_id });
    return run.output.status === "ok" ? (run.output.result?.terms ?? []).map((t) => t.trim()).filter(Boolean) : [];
  } catch {
    return [];
  }
}

/** The words the search adds to the question, capped. */
export function expansionText(terms: string[]): string {
  return terms.join(" ").slice(0, MAX_EXPANSION_CHARS);
}
