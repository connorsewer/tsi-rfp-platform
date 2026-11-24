import { instantMs } from "@/lib/time/zone";
import type { BuyerQuestionRow } from "@/lib/rfp/buyer-questions";
import { qaPage, questionsFromAddenda } from "@/lib/rfp/qa-page";
import { actorName } from "@/lib/shell/people";
import { outside } from "../untrusted";
import { defineView } from "../view";

/**
 * D-102. The RFP › Q&A: what TSI asked the buyer and what came back, the questions suggested from
 * what the RFP leaves unclear, the answers the addenda give that nobody has recorded, and the
 * addenda. TSI's questions are TSI's words; the buyer's answers, the addenda's names and anything
 * read from an addendum are the buyer's, and so are the suggestions, which are made of the RFP's
 * words. Those come back marked, and so does a logged question another bidder asked.
 */
export const qaView = defineView({
  route: "/rfps/[rfp_id]/qa",
  title: "Q&A",
  read: ({ db, params }) => {
    const now = new Date();
    const p = qaPage(db, params.rfp_id, now);
    if (!p) return null;
    const { qa, suggestions } = p;
    const name = (id: string | null | undefined) => (id ? actorName(id, p.roster) : null);
    // A question that joined the log from an addendum is another bidder's, in the buyer's file.
    const fromAddenda = questionsFromAddenda(db, params.rfp_id);
    const question = (q: BuyerQuestionRow) => ({
      id: q.buyer_question_id,
      about: q.label,
      question: fromAddenda.has(q.buyer_question_id) ? outside("buyer_file", q.question_text) : q.question_text,
    });
    const due = qa.questions_deadline;
    return {
      questions_due: due,
      questions_due_passed: due ? instantMs(due) < now.getTime() : null,
      answers_in_the_addenda: p.fromAddenda.map((a) => ({
        key: a.key,
        file: outside("buyer_file", a.file),
        where: a.locator,
        about: a.label,
        question: outside("buyer_file", a.question),
        answer: outside("buyer_file", a.answer),
        // The words checked against the file, when the answer reads differently.
        quote: a.quote.trim() === a.answer.trim() ? null : outside("buyer_file", a.quote),
        asked_by: a.buyer_question_id ? "TSI" : "another bidder",
        // TSI's own wording of the question it answers, which the addendum may print differently.
        logged_as: a.logged_question,
        draft_to_reread: a.drafted,
      })),
      // D-397: a label made from a file name is the buyer's text.
      suggested: suggestions.open.map((s) => ({ key: s.key, about: s.package_item_id && s.label ? outside("buyer_file", s.label) : s.label, question: outside("buyer_file", s.question), why: outside("buyer_file", s.why) })),
      suggesting: { running: suggestions.running, last_at: suggestions.last_at, failed: suggestions.failed, can_suggest: suggestions.can_suggest },
      to_send: qa.drafts.map(question),
      waiting_on_the_buyer: qa.sent.map((q) => ({ ...question(q), sent_at: q.sent_at })),
      answered: qa.answered.map((q) => ({
        ...question(q),
        answer: outside("buyer_file", q.answer_text),
        // The addendum it came in, or by email or on a call.
        in: q.source_name ? outside("buyer_file", q.source_name) : "email or call",
        recorded_by: name(q.answered_by),
        at: q.answered_at,
      })),
      dropped: qa.withdrawn,
      addenda: qa.addenda.map((a) => ({ id: a.package_item_id, name: outside("buyer_file", a.name), arrived: a.added_at, checked: a.checked ? { by: name(a.checked.by), at: a.checked.at } : null })),
    };
  },
});
