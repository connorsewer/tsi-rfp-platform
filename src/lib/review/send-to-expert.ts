import { and, eq, inArray } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { people, sme_questions } from "@/lib/domain/schema";
import { makeExpertRequest } from "./expert-desk";
import { expertQuestionText } from "@/lib/governance/expert-text";
import { approveDispatch } from "./sme";

/**
 * Signet Lite B6: every question waiting for one expert on one RFP goes out with one press. The press names
 * the exact questions the person saw, so one that arrived after the page loaded stays waiting. Every
 * approval and link step runs in one transaction: a question that cannot go means none goes. The one email
 * is the caller's, after the commit, since an email cannot roll back.
 */
export type SentToExpert = {
  person_id: string;
  name: string;
  count: number;
  /** The new link, when this press made one; null when every question went on the link they have. */
  path: string | null;
  expires_at: string;
  replaced: boolean;
  review_ids: string[];
  /** Each question's subject and words, in the order sent, for the one email. */
  questions: Array<{ subject: string; body: string }>;
  due_at: string | null;
};

export function sendToExpert(
  db: Db,
  input: { rfp_id: string; sme_person_id: string; sme_question_ids: string[]; actor_id: string; now?: Date },
): { ok: true; sent: SentToExpert } | { ok: false; message: string } {
  if (!input.actor_id) return { ok: false, message: "Sending to an expert needs a named person." };
  const ids = [...new Set(input.sme_question_ids)];
  if (!ids.length) return { ok: false, message: "Choose at least one question." };
  const person = db.select({ id: people.person_id, name: people.name }).from(people).where(eq(people.person_id, input.sme_person_id)).get();
  if (!person) return { ok: false, message: "That person is not on People." };
  const rows = db
    .select()
    .from(sme_questions)
    .where(and(eq(sme_questions.rfp_id, input.rfp_id), inArray(sme_questions.sme_question_id, ids)))
    .all();
  const byId = new Map(rows.map((r) => [r.sme_question_id, r]));
  for (const id of ids) {
    const q = byId.get(id);
    if (!q) return { ok: false, message: "A question on this press is not on this RFP. Reload the page and try again." };
    if (q.sme_person_id !== person.id) return { ok: false, message: `A question on this press is no longer for ${person.name}. Reload the page and try again.` };
    if (q.status !== "pending_dispatch_approval") return { ok: false, message: `A question on this press was already sent or closed. Reload the page and try again.` };
  }
  let sent: SentToExpert | null = null;
  try {
    db.transaction(() => {
      for (const id of ids) {
        const q = byId.get(id)!;
        const approved = approveDispatch(db, { sme_question_id: id, approved_by: input.actor_id, now: input.now });
        if (!approved.ok) throw new Error(approved.error);
        const link = makeExpertRequest(db, {
          target_type: "sme_question",
          target_id: id,
          reviewer_person_id: person.id,
          requested_by: input.actor_id,
          requested_action: expertQuestionText(q.subject),
          due_at: approved.question.due_at,
          now: input.now,
        });
        if (!link.ok) throw new Error(link.message);
        if (!sent)
          sent = {
            person_id: person.id,
            name: person.name,
            count: 0,
            path: link.path,
            expires_at: link.expires_at,
            replaced: link.replaced,
            review_ids: [],
            questions: [],
            due_at: approved.question.due_at,
          };
        sent.count += 1;
        // A link made earlier in this press is the one they get.
        sent.path ??= link.path;
        sent.expires_at = link.expires_at;
        sent.review_ids.push(link.request.review_id);
        sent.questions.push({ subject: expertQuestionText(q.subject), body: expertQuestionText(q.body) });
        // The soonest due date is the one the email names.
        if (approved.question.due_at && (!sent.due_at || approved.question.due_at < sent.due_at)) sent.due_at = approved.question.due_at;
      }
    });
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : "Nothing was sent. Try again." };
  }
  return { ok: true, sent: sent! };
}

/** The one email's words: one question as itself, several as a numbered list of their words under a count. */
export function expertEmailWords(sent: Pick<SentToExpert, "questions">): { count: number; topic?: string; body: string } {
  if (sent.questions.length === 1) return { count: 1, topic: sent.questions[0].subject, body: sent.questions[0].body };
  return { count: sent.questions.length, body: sent.questions.map((q, n) => `${n + 1}. ${q.subject}\n${q.body}`).join("\n\n") };
}
