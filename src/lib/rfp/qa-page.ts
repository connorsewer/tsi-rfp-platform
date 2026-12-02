import { and, asc, eq, sql } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { requirements, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { openAddendumAnswers } from "./addendum-answers";
import { buyerQa } from "./buyer-questions";
import { suggestionsState } from "./buyer-suggestions";
import { peopleNames } from "@/lib/people/roster";
import { rowNamer } from "@/lib/extract/row-name";

/**
 * What the RFP › Q&A shows (D-102): the page renders it, and Ask reads it
 * through its view. The log of questions to the buyer with the addenda, the suggested questions,
 * the answers the addenda give that nobody has recorded, and the RFP's questions for "About".
 * Null when the RFP doesn't exist.
 */
export function qaPage(db: Db, rfp_id: string, now = new Date()) {
  const rfp = db.select({ name: rfp_opportunities.rfp_name }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  if (!rfp) return null;
  const qa = buyerQa(db, rfp_id);
  const questions = db
    .select({ id: requirements.requirement_id, label: requirements.source_label, ordinal: requirements.ordinal, text: requirements.requirement_text })
    .from(requirements)
    .where(and(eq(requirements.rfp_id, rfp_id), eq(requirements.kind, "question")))
    .orderBy(asc(requirements.ordinal))
    .all();
  const named = rowNamer(db, rfp_id);
  const roster = peopleNames(db);
  return { rfp, qa, questions: questions.map((q) => ({ ...q, name: named(q.id) })), roster, suggestions: suggestionsState(db, rfp_id, now), fromAddenda: openAddendumAnswers(db, rfp_id) };
}

/**
 * The logged questions that joined the log from an addendum: another bidder asked them,
 * so their words are the buyer's file's, not TSI's. Recording one writes its `drafted` event with
 * the addendum answer's key.
 */
export function questionsFromAddenda(db: Db, rfp_id: string): Set<string> {
  return new Set(
    db
      .select({ id: workflow_events.related_object_id })
      .from(workflow_events)
      .where(and(eq(workflow_events.rfp_id, rfp_id), eq(workflow_events.event_type, "buyer_question.drafted"), sql`json_extract(${workflow_events.metadata}, '$.addendum_answer') is not null`))
      .all()
      .map((e) => e.id)
      .filter((id): id is string => !!id),
  );
}
