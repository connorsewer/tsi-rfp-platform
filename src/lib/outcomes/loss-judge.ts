import { and, desc, eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import type { AiGateway, JudgeAnswer, JudgeQuestion } from "@/lib/ai-gateway/contracts";
import { judgePromptHash } from "@/lib/ai-gateway/judge";
import { ai_runs } from "@/lib/domain/schema";
import { mapLimit } from "@/lib/concurrency";
import { policy } from "@/config/policy";
import { LOSS_THEMES, type LossTheme } from "./lessons";

/**
 * D-039. Jev reads why each similar bid was lost, one yes/no question per theme, instead of
 * the keyword rules. A read is logged in `ai_runs` like every judge call and reused by its
 * prompt hash, so a loss is read once, not on every page view. Without a stored read (or with
 * no TypeSafe key, where a read would be a paid fallback call on a page view) the keyword
 * rules stand for that loss.
 *
 * Checked live on 12 loss reasons: Jev put all 12 in the right themes at 0.7; the keyword rules
 * got 7. They missed a late submission ("after the deadline"), a rival's contract history and
 * two losses on approach where "lowest" or "rates were competitive" read as price.
 */

const DESCRIPTIONS: Record<Exclude<LossTheme, "other">, string> = {
  price: "TSI's price, fees or rates",
  incumbent: "the buyer staying with or favouring the current vendor",
  experience: "TSI's experience, references or similar past work",
  compliance: "a missed requirement, disqualification, late or badly formatted submission",
  approach: "TSI's proposed approach, methodology, staffing or solution",
};
export const LOSS_QUESTIONS: JudgeQuestion[] = LOSS_THEMES.map(([theme]) => ({ kind: "noul", id: theme, question: `Was this loss at least partly about ${DESCRIPTIONS[theme]}?` }));

/** New reads a single page view may make; the rest keep the keyword themes until read. */
const READS_PER_VIEW = 12;

function themesFrom(answers: JudgeAnswer[], accept: number): LossTheme[] {
  const hits = answers.filter((a) => a.kind === "noul" && a.probability >= accept).map((a) => a.id as LossTheme);
  return hits.length ? hits : ["other"];
}

function storedRead(db: Db, text: string): JudgeAnswer[] | null {
  const row = db
    .select({ output: ai_runs.output })
    .from(ai_runs)
    .where(and(eq(ai_runs.prompt_hash, judgePromptHash({ loss_reason: text }, LOSS_QUESTIONS)), eq(ai_runs.judge_adapter, "typesafe"), eq(ai_runs.status, "ok")))
    .orderBy(desc(ai_runs.generated_at))
    .get();
  const answers = (row?.output as { answers?: JudgeAnswer[] } | null)?.answers;
  return answers?.length ? answers : null;
}

/** Jev's themes per loss text: stored reads first, then up to `READS_PER_VIEW` new ones. */
export async function readLossThemes(
  db: Db,
  gateway: Pick<AiGateway, "judge">,
  texts: string[],
  opts: { rfp_id: string | null; correlation_id: string; read_new: boolean },
): Promise<Map<string, LossTheme[]>> {
  const accept = policy.decision.loss_theme_accept.value;
  const out = new Map<string, LossTheme[]>();
  const unread: string[] = [];
  for (const text of new Set(texts.filter((t) => t.trim()))) {
    const stored = storedRead(db, text);
    if (stored) out.set(text, themesFrom(stored, accept));
    else unread.push(text);
  }
  if (!opts.read_new) return out;
  await mapLimit(unread.slice(0, READS_PER_VIEW), 4, async (text) => {
    try {
      const result = await gateway.judge({ loss_reason: text }, LOSS_QUESTIONS, { rfp_id: opts.rfp_id, correlation_id: opts.correlation_id });
      if (result.answers.length) out.set(text, themesFrom(result.answers, accept));
    } catch {
      // Judge unavailable. The keyword themes stand for this loss.
    }
  });
  return out;
}
