import { KIND_WORDS, myFeedback, STATUS_WORDS } from "@/lib/feedback/notes";
import { defineView } from "../view";

/**
 * My feedback (D-239): the notes the person sent the team about Signet, where each stands and the
 * answers, newest first. Only their own; a super admin's Everyone's list isn't read here. The words
 * are the person's and the team's, nobody's outside TSI. Reading it marks nothing as seen.
 */
export const feedbackView = defineView({
  route: "/feedback",
  title: "My feedback",
  read: ({ db, principal }) => ({
    notes: myFeedback(db, principal.actor_id)
      .slice(0, 30)
      .map((n) => ({
        note_id: n.note_id,
        kind: KIND_WORDS[n.kind],
        status: STATUS_WORDS[n.status],
        sent_at: n.sent_at,
        page: n.path,
        rfp: n.rfp?.rfp_name ?? null,
        words: n.body,
        answers: n.replies.map((r) => ({ from: r.author, at: r.written_at, words: r.body })),
      })),
  }),
});
