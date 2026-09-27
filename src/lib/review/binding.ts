import { and, desc, eq, inArray } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import type { AiGateway, JudgeQuestion, TokenUsage } from "@/lib/ai-gateway/contracts";
import { currentJevModel, judgePromptHash } from "@/lib/ai-gateway/judge";
import { ai_runs } from "@/lib/domain/schema";
import { advisory, readNoul } from "@/lib/ai-gateway/judge-read";
import { plainText } from "@/lib/text/rich";

/**
 * D-044. Jev reads whether a draft commits TSI to something the buyer could hold it to, so
 * the answers that bind TSI are reviewed first. One `noul` over the requirement and the draft,
 * asked beside the coverage read when the citations are checked, and logged in `ai_runs` like
 * every judge call; the review queue finds a TypeSafe read again by its prompt hash, so
 * ordering costs no call.
 *
 * Checked live before building: drafts stating a fee, a service level with credits, insurance
 * limits, breach notice, FDCPA compliance or an accepted indemnity read 0.89 to 0.95; company
 * history, offices, culture, an org chart, training and awards read 0.05 to 0.49. Asked on the
 * requirement alone the gap was narrower (0.48 against 0.28), so the draft is read.
 */

export const BINDING_QUESTION: JudgeQuestion = {
  kind: "noul",
  id: "binding",
  question: "Does this draft commit TSI to something the buyer could hold it to, such as a price, a deadline, a service level, or a legal, insurance or security term?",
};

/** Drafts are long; the commitments sit in the text, not its tail. */
const ANSWER_CHARS = 4000;

const bindingState = (requirement: string, answer: string) => ({ requirement, draft: plainText(answer).slice(0, ANSWER_CHARS) });

/** The `prompt_hash` a TypeSafe read of this pair is logged under. */
export const bindingPromptHash = (requirement: string, answer: string) => judgePromptHash(bindingState(requirement, answer), [BINDING_QUESTION]);

export interface BindingRead {
  probability: number;
  calibrated: boolean;
  usage: TokenUsage;
}

/** Advisory: when the judge is unavailable there is no read and the answer keeps its place. */
export async function bindingCheck(
  gateway: Pick<AiGateway, "judge">,
  requirement: string,
  answer: string,
  opts: { rfp_id: string | null; correlation_id: string },
): Promise<BindingRead | null> {
  return (
    (await advisory(async () => {
      const result = await gateway.judge(bindingState(requirement, answer), [BINDING_QUESTION], { ...opts, cache: true, feature: "binding" });
      const probability = readNoul(result, "binding");
      return probability === null ? null : { probability, calibrated: result.calibrated, usage: result.usage };
    })) ?? null
  );
}

/**
 * The stored read per key, from `ai_runs`, of these very words. Backlog M3: an edited version
 * never borrows the read of the version it came from. Until its own read lands it has none, so
 * it isn't marked as committing TSI and bulk approve leaves it out. Words read before (a
 * restored version) keep their read, because it is theirs.
 */
export function storedBinding(db: Db, entries: Array<{ key: string; requirement: string; answer: string }>): Map<string, number> {
  const hashes = entries.map((e) => bindingPromptHash(e.requirement, e.answer));
  const all = [...new Set(hashes)];
  const out = new Map<string, number>();
  if (!all.length) return out;
  const found = new Map<string, number>();
  const current = currentJevModel(db);
  const rows = db
    .select({ hash: ai_runs.prompt_hash, output: ai_runs.output })
    .from(ai_runs)
    // Jev audit: like storedJudgeRead, a read from an older Jev doesn't count once a newer one answers.
    .where(and(inArray(ai_runs.prompt_hash, all), eq(ai_runs.status, "ok"), ...(current ? [eq(ai_runs.model_id, current)] : [])))
    .orderBy(desc(ai_runs.generated_at))
    .all();
  for (const row of rows) {
    if (found.has(row.hash)) continue;
    const read = (row.output as { answers?: Array<{ id: string; kind: string; probability?: number }> } | null)?.answers?.find((a) => a.id === "binding");
    if (read?.kind === "noul" && typeof read.probability === "number") found.set(row.hash, read.probability);
  }
  entries.forEach((e, i) => {
    if (found.has(hashes[i])) out.set(e.key, found.get(hashes[i])!);
  });
  return out;
}
