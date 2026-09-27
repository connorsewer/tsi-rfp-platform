import type { Db } from "@/lib/domain/db";
import type { AiGateway, JudgeAnswer, JudgeQuestion } from "@/lib/ai-gateway/contracts";
import { storedJudgeRead } from "@/lib/ai-gateway/judge";
import { mapLimit } from "@/lib/concurrency";
import { policy } from "@/config/policy";
import { LOSS_THEMES, lossText, type LossTheme } from "./lessons";
import { latestDebrief, trackRecord } from "./outcomes";
import { latestOutcomes } from "./signals";

/**
 * D-040. Jev reads why each similar bid was lost, one yes/no question per theme, instead of
 * the keyword rules. A read is logged in `ai_runs` like every judge call and reused by its
 * prompt hash, so a loss is read once, not on every page view. Without a stored read (or with
 * no TypeSafe key, where a read would be a paid fallback call on a page view) the keyword
 * rules stand for that loss.
 *
 * Audit D-06: the Decision page only reads stored themes. A new read happens when a loss is
 * recorded or its debrief is (`readLossOnRecord`), in the background, so opening a page never
 * spends money.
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

const storedRead = (db: Db, text: string): JudgeAnswer[] | null => storedJudgeRead(db, { loss_reason: text }, LOSS_QUESTIONS)?.answers ?? null;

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
      const result = await gateway.judge({ loss_reason: text }, LOSS_QUESTIONS, { rfp_id: opts.rfp_id, correlation_id: opts.correlation_id, feature: "loss_themes" });
      if (result.answers.length) out.set(text, themesFrom(result.answers, accept));
    } catch {
      // Judge unavailable. The keyword themes stand for this loss.
    }
  });
  return out;
}

/**
 * Audit D-06. When an RFP's outcome or debrief is recorded as a loss, Jev reads its text once, in
 * the background (callers don't wait), and the read is stored for every later Decision page.
 * Needs the TypeSafe key: without it a read would be a paid fallback call, and the keyword
 * themes stand.
 */
export async function readLossOnRecord(db: Db, gateway: Pick<AiGateway, "judge">, rfp_id: string): Promise<void> {
  if (!process.env.TYPESAFE_API_KEY) return;
  const outcome = latestOutcomes(db).get(rfp_id);
  if (outcome?.final_outcome !== "lost") return;
  const text = lossText({ reason: outcome.outcome_reason, what_to_change: latestDebrief(db, rfp_id)?.what_to_change ?? null });
  if (!text.trim()) return;
  await readLossThemes(db, gateway, [text], { rfp_id, correlation_id: `loss-themes-${rfp_id}`, read_new: true }).catch(() => undefined);
}

/**
 * Losses recorded before reads moved off the page view: generating a decision package (a paid
 * act a person starts) reads the similar losses that have no stored read yet, in the background.
 */
export async function readSimilarLosses(db: Db, gateway: Pick<AiGateway, "judge">, rfp_id: string): Promise<void> {
  if (!process.env.TYPESAFE_API_KEY) return;
  const texts = trackRecord(db, rfp_id, Infinity)
    .lines.filter((l) => l.final_outcome === "lost")
    .map(lossText);
  if (texts.length === 0) return;
  await readLossThemes(db, gateway, texts, { rfp_id, correlation_id: `loss-themes-${rfp_id}`, read_new: true }).catch(() => undefined);
}
