import { and, eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { proposed_changes, requirements, response_items } from "@/lib/domain/schema";
import { openQuestionsByRun } from "@/lib/draft/draft";
import { leftoversIn } from "@/lib/retrieve/import/tidy";
import { isApprovedStatus } from "@/lib/review/approved";
import { answerMark, type AnswerMark } from "./answer-mark";
import { cleanAnswerIds } from "./clean-approve";
import { questionChangedSince } from "./question-changed";

/** Each question's mark on this RFP, by requirement id, and how many Approve N clean would approve: one read for both. */
export function answerMarks(db: Db, rfp_id: string): { marks: Map<string, AnswerMark>; clean: number } {
  const rows = db
    .select({ r: response_items })
    .from(response_items)
    .innerJoin(requirements, eq(requirements.requirement_id, response_items.requirement_id))
    .where(and(eq(response_items.rfp_id, rfp_id), eq(requirements.kind, "question")))
    .all();
  const latest = new Map<string, (typeof rows)[number]["r"]>();
  for (const { r } of rows) if ((latest.get(r.requirement_id)?.version ?? 0) < r.version) latest.set(r.requirement_id, r);
  const clean = new Set(cleanAnswerIds(db, rfp_id));
  const asked = openQuestionsByRun(db, [...latest.values()].map((r) => r.ai_run_id));
  // An approval settles the words the question had by then, so only a later change marks the answer again.
  const readAt = (r: (typeof rows)[number]["r"]) => (isApprovedStatus(r.status) && (r.final_approved_at ?? r.owner_approved_at)) || r.created_at;
  const moved = questionChangedSince(db, [...latest.values()].map((r) => ({ response_item_id: r.response_item_id, requirement_id: r.requirement_id, created_at: readAt(r) })));
  const waiting = db
    .select({ id: proposed_changes.target_id, source: proposed_changes.source, base: proposed_changes.base_version })
    .from(proposed_changes)
    .where(and(eq(proposed_changes.rfp_id, rfp_id), eq(proposed_changes.target_type, "response_item"), eq(proposed_changes.decision, "pending")))
    .all();
  // A guess written on an older version can no longer be kept, so it is nobody's next step.
  const guess = new Set(waiting.filter((w) => w.source === "best_guess" && w.base === (latest.get(w.id)?.version ?? 0)).map((w) => w.id));
  const change = new Set(waiting.filter((w) => w.source !== "best_guess").map((w) => w.id));
  const questions = db.select({ id: requirements.requirement_id }).from(requirements).where(and(eq(requirements.rfp_id, rfp_id), eq(requirements.kind, "question"))).all();
  const out = new Map<string, AnswerMark>();
  for (const { id } of questions) {
    const r = latest.get(id);
    out.set(
      id,
      answerMark({
        drafted: !!r,
        approved: isApprovedStatus(r?.status),
        blanks: !!r && (leftoversIn(r.response_text).length > 0 || (r.ai_run_id ? (asked.get(r.ai_run_id)?.length ?? 0) : 0) > 0),
        question_changed: !!r && moved.has(r.response_item_id),
        proposed_change: change.has(id),
        best_guess: guess.has(id),
        clean: !!r && clean.has(r.response_item_id),
      }),
    );
  }
  return { marks: out, clean: clean.size };
}

export { answerMark, type AnswerMark, type MarkFacts } from "./answer-mark";
