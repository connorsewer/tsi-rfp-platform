import { and, eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { proposed_changes, requirements, response_items } from "@/lib/domain/schema";
import { openQuestionsFor } from "@/lib/draft/draft";
import { leftoversIn } from "@/lib/retrieve/import/tidy";
import { isApprovedStatus } from "@/lib/review/approved";
import { cleanAnswerIds } from "./clean-approve";
import { questionChangedSince } from "./question-changed";

/**
 * The Draft page's one mark per answer (Lite walk, Draft notes 3 to 6). One read per page, so the row, the Show
 * counts, the section counts and Approve N clean can never disagree: Library clean is shown exactly when the answer
 * is in `cleanAnswerIds`, the list Approve N clean approves.
 *
 * The order is fixed, the first that holds wins: an answer with a blank is To confirm whatever else it is (a blank
 * is never hidden inside a Library mark), then a question changed since (D-521), a change waiting for a person, a
 * best guess waiting, then Library to read (written, not clean: a person reads it on its own) and Library clean.
 * Approved and Not drafted sit outside that order.
 */
export type AnswerMark = "not_drafted" | "to_confirm" | "question_changed" | "proposed_change" | "best_guess" | "to_read" | "clean" | "approved";

/** What one answer's mark is chosen from. */
export interface MarkFacts {
  drafted: boolean;
  approved: boolean;
  blanks: boolean;
  question_changed: boolean;
  proposed_change: boolean;
  best_guess: boolean;
  clean: boolean;
}

/** The mark, from the facts, in the order above. */
export function answerMark(f: MarkFacts): AnswerMark {
  if (f.best_guess && !f.drafted) return "best_guess";
  if (!f.drafted) return "not_drafted";
  if (f.blanks) return "to_confirm";
  if (f.question_changed) return "question_changed";
  if (f.proposed_change) return "proposed_change";
  if (f.best_guess) return "best_guess";
  if (f.approved) return "approved";
  return f.clean ? "clean" : "to_read";
}

/** Each question's mark on this RFP, by requirement id. */
export function answerMarks(db: Db, rfp_id: string): Map<string, AnswerMark> {
  const rows = db
    .select({ r: response_items })
    .from(response_items)
    .innerJoin(requirements, eq(requirements.requirement_id, response_items.requirement_id))
    .where(and(eq(response_items.rfp_id, rfp_id), eq(requirements.kind, "question")))
    .all();
  const latest = new Map<string, (typeof rows)[number]["r"]>();
  for (const { r } of rows) if ((latest.get(r.requirement_id)?.version ?? 0) < r.version) latest.set(r.requirement_id, r);
  const clean = new Set(cleanAnswerIds(db, rfp_id));
  const moved = questionChangedSince(db, [...latest.values()]);
  const waiting = db
    .select({ id: proposed_changes.target_id, source: proposed_changes.source })
    .from(proposed_changes)
    .where(and(eq(proposed_changes.rfp_id, rfp_id), eq(proposed_changes.target_type, "response_item"), eq(proposed_changes.decision, "pending")))
    .all();
  const guess = new Set(waiting.filter((w) => w.source === "best_guess").map((w) => w.id));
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
        blanks: !!r && (leftoversIn(r.response_text).length > 0 || openQuestionsFor(db, r.ai_run_id).length > 0),
        question_changed: !!r && moved.has(r.response_item_id),
        proposed_change: change.has(id),
        best_guess: guess.has(id),
        clean: !!r && clean.has(r.response_item_id),
      }),
    );
  }
  return out;
}

/** The Show filter's counts, from the same marks. */
export function markCounts(marks: ReadonlyMap<string, AnswerMark>): { all: number; best_guess: number; to_confirm: number; not_approved: number } {
  let best_guess = 0;
  let to_confirm = 0;
  let not_approved = 0;
  for (const m of marks.values()) {
    if (m === "best_guess") best_guess++;
    if (m === "to_confirm") to_confirm++;
    if (m !== "approved") not_approved++;
  }
  return { all: marks.size, best_guess, to_confirm, not_approved };
}
