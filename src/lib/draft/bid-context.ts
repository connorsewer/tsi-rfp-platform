import { and, desc, eq, isNull, or } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { buyer_questions, requirements, sme_questions } from "@/lib/domain/schema";
import { isAnswerWords } from "@/lib/review/verdict-words";
import type { UntrustedText } from "@/lib/ai-gateway/contracts";
import { kickoffAnswers } from "@/lib/decide/kickoff";
import { latestWinThemes } from "@/lib/decide/win-themes";
import { clip as clipTo } from "@/lib/text/clip";

/**
 * D-114. What the team already knows about this bid, for the drafter:
 * - how TSI is positioning it: the kick-off answers on the work, the problem, the solution, the
 *   pain points, the differentiators, the buyer's wording and the key themes (the drafted win
 *   themes until a person saves that answer);
 * - what the buyer said: its answers to TSI's questions about this question, and the ones about
 *   the whole RFP;
 * - what an expert said about this question, once someone recorded the reply.
 * All of it goes to the model fenced as untrusted text: people paste buyer and email text into
 * these boxes. None of it is a citable source; the prompt says how each one may be used.
 */

/**
 * Kick-off questions (by their D-113 ids) that don't say how to write: who the competitors are
 * (an answer never names them), and the checklist ones the plan already acts on. Every other
 * answer goes, including a question a super admin added.
 */
export const KICKOFF_NOT_FOR_DRAFTING: ReadonlySet<string> = new Set(["competitors", "evaluation", "references", "nda", "pricing_legal"]);
const THEMES = "themes";
const ANSWER_CHARS = 1_200;
/** Buyer answers about the RFP as a whole, newest first. Enough for the common clarifications, cheap per question. */
const RFP_WIDE_ANSWERS = 5;
const EXPERT_REPLIES = 3;

const clip = (s: string, n = ANSWER_CHARS) => clipTo(s, n);

export interface BidContext {
  positioning: UntrustedText[];
  buyer_answers: UntrustedText[];
  expert_replies: UntrustedText[];
}

export function bidContext(db: Db, rfp_id: string, requirement_id: string): BidContext {
  const items = (kickoffAnswers(db, rfp_id)?.items ?? []).filter((i) => i.answer.trim() && !KICKOFF_NOT_FOR_DRAFTING.has(i.id));
  const positioning: UntrustedText[] = items.map((i) => ({ source_object_type: "kickoff_answer", source_object_id: `kickoff-${i.id}`, text: `${i.question}\n${clip(i.answer.trim())}` }));
  // Until a person saves the key-themes answer, the plan's drafted themes stand in for it.
  if (!items.some((i) => i.id === THEMES)) {
    const themes = latestWinThemes(db, rfp_id)?.themes ?? [];
    if (themes.length) positioning.push({ source_object_type: "win_themes", source_object_id: "win-themes", text: themes.map((t) => `- ${t.theme}`).join("\n") });
  }

  const answered = db
    .select({ id: buyer_questions.buyer_question_id, q: buyer_questions.question_text, a: buyer_questions.answer_text, about: buyer_questions.requirement_id })
    .from(buyer_questions)
    .where(and(eq(buyer_questions.rfp_id, rfp_id), eq(buyer_questions.status, "answered"), or(eq(buyer_questions.requirement_id, requirement_id), isNull(buyer_questions.requirement_id))))
    .orderBy(desc(buyer_questions.answered_at))
    .all()
    .filter((b) => b.a?.trim());
  const own = answered.filter((b) => b.about === requirement_id);
  const wide = answered.filter((b) => b.about === null).slice(0, RFP_WIDE_ANSWERS);
  const buyer_answers = [...own, ...wide].map((b) => ({
    source_object_type: b.about ? "buyer_answer_this_question" : "buyer_answer_whole_rfp",
    source_object_id: b.id,
    text: `TSI asked: ${clip(b.q, 600)}\nThe buyer answered: ${clip(b.a!)}`,
  }));

  const expert_replies = db
    .select({ id: sme_questions.sme_question_id, subject: sme_questions.subject, body: sme_questions.body, reply: sme_questions.answer_text, verdict: sme_questions.verdict })
    .from(sme_questions)
    .where(and(eq(sme_questions.rfp_id, rfp_id), eq(sme_questions.requirement_id, requirement_id), eq(sme_questions.status, "answered")))
    .orderBy(desc(sme_questions.answered_at))
    .limit(EXPERT_REPLIES)
    .all()
    .filter((q) => q.reply?.trim() && isAnswerWords(q.verdict))
    .map((q) => ({ source_object_type: "expert_reply", source_object_id: q.id, text: `Asked: ${clip(`${q.subject}. ${q.body}`, 600)}\nThe expert replied: ${clip(q.reply!)}` }));

  return { positioning, buyer_answers, expert_replies };
}

export const hasBidContext = (c: BidContext) => c.positioning.length + c.buyer_answers.length + c.expert_replies.length > 0;

/**
 * The weight the buyer scores a question with: its section's when the section is weighted (points
 * are usually given per section, and a question's own share would sit on a different scale),
 * else its own. Left out when neither was read. Autopilot drafts the heaviest first and review takes them first among equal risk.
 */
export function scoringWeights(db: Db, rfp_id: string): Map<string, number> {
  const rows = db
    .select({ id: requirements.requirement_id, parent: requirements.parent_requirement_id, weight: requirements.evaluation_weight })
    .from(requirements)
    .where(eq(requirements.rfp_id, rfp_id))
    .all();
  const own = new Map(rows.map((r) => [r.id, r.weight] as const));
  const out = new Map<string, number>();
  for (const r of rows) {
    const w = (r.parent ? own.get(r.parent) : null) ?? r.weight;
    if (w != null && w > 0) out.set(r.id, w);
  }
  return out;
}

/** Heaviest first; unweighted questions after, and ties keep the caller's order. */
export const byWeight =
  (weights: ReadonlyMap<string, number>) =>
  (a: string, b: string): number =>
    (weights.get(b) ?? -1) - (weights.get(a) ?? -1);
