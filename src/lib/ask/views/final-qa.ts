import { eq } from "drizzle-orm";
import { people, rfp_opportunities } from "@/lib/domain/schema";
import { finalQaStatus } from "@/lib/export/final-qa";
import { responseRead } from "@/lib/export/response-read";
import { stageCard } from "@/lib/ingest/stage-checks";
import { actorName } from "@/lib/shell/people";
import { defineView } from "../view";

/**
 * Review › Final QA: where final QA stands, the Draft or Review checks that stand before the next
 * act, who started and signed it off with what they checked, and the read across the whole
 * response. The read and its quotes are of TSI's own approved answers, and the checks' notes and
 * the sign-off note are TSI's words, so nothing here comes back marked.
 */
export const finalQaView = defineView({
  route: "/rfps/[rfp_id]/review/final-qa",
  title: "Final QA",
  read: ({ db, params }) => {
    const { rfp_id } = params;
    if (!db.select({ id: rfp_opportunities.rfp_id }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get()) return null;
    const roster = new Map(db.select({ id: people.person_id, name: people.name }).from(people).all().map((p) => [p.id, p.name] as const));
    const who = (id: string | null | undefined) => (id ? actorName(id, roster) : null);
    const qa = finalQaStatus(db, rfp_id);
    // D-151: the Draft checks stand before starting final QA, the Review checks before the sign-off.
    const card = qa.state === "ready" ? stageCard(db, rfp_id, "draft") : qa.state === "in_qa" ? stageCard(db, rfp_id, "review") : null;
    const started = qa.state === "in_qa" || qa.state === "signed_off";
    const whole = started ? responseRead(db, rfp_id) : null;
    return {
      state: qa.state,
      not_ready: qa.state === "not_ready" ? { reason: qa.reason, questions: qa.questions, unapproved: qa.unapproved } : null,
      questions_approved: qa.state === "ready" ? qa.questions : null,
      checks_first: card ? { stage: card.stage, title: card.title, ask_how_submitted: card.ask_method, checks: card.checks.map((c) => ({ key: c.key, label: c.label, done: c.done, not_applicable: c.not_applicable, by: c.who, note: c.note })) } : null,
      started: started ? { by: who(qa.started_by), at: qa.started_at } : null,
      signed_off: qa.state === "signed_off" ? { by: who(qa.signed_off_by), at: qa.signed_off_at, what_was_checked: qa.note } : null,
      across_the_response: whole
        ? {
            answers: whole.answers,
            read: whole.read ? { at: whole.read.at, answers_changed_since: whole.read.stale } : null,
            reading: whole.reading,
            failed: whole.failed,
            findings: whole.findings.map((f) => ({ kind: f.kind, summary: f.summary, questions: f.questions, quotes: f.quotes })),
          }
        : null,
      next:
        qa.state === "not_ready"
          ? qa.unapproved > 0
            ? "approve_every_question"
            : null
          : qa.state === "ready"
            ? card
              ? "confirm_draft_checks"
              : "start_final_qa"
            : qa.state === "in_qa"
              ? card
                ? "confirm_review_checks"
                : "sign_off_final_qa"
              : "authorize_submission",
    };
  },
});
