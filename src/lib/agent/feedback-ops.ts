import { z } from "zod";
import type { Db } from "@/lib/domain/db";
import { FEEDBACK_STATUS } from "@/lib/domain/enums";
import { allFeedback, answersFeedback, feedbackPicture, REPLY_MAX, replyToFeedback, type FeedbackView } from "@/lib/feedback/notes";
import { DAY_MS } from "@/lib/time/day";
import { define, untrusted, type AgentIdentity, type Op } from "./ops";

/**
 * D-239. Feedback for a super admin's agent key: the notes people sent from Send feedback, and the
 * answer to each, as Signet. A Claude triage loop reads the open ones, matches them to work in hand,
 * and answers on the note; the sender reads the answer on My feedback and on Today. What a person
 * wrote goes out fenced as untrusted record text; the path holds ids only.
 */

const NOT_ANSWERER = "Feedback is a super admin's to read and answer: ask one to make a key for it in Settings › Agents.";

const answerer = (db: Db, agent: Pick<AgentIdentity, "on_behalf_of">) => answersFeedback(db, agent.on_behalf_of);

const outOf = (n: FeedbackView) => ({
  note_id: n.note_id,
  sent_at: n.sent_at,
  sender: n.sender,
  kind: n.kind,
  status: n.status,
  status_at: n.status_at,
  via: n.via,
  page: n.path,
  page_title: untrusted(n.page_title, "record"),
  rfp_id: n.rfp?.rfp_id ?? null,
  viewport: n.viewport,
  build: n.build,
  has_picture: n.has_picture,
  body: untrusted(n.body, "record"),
  replies: n.replies.map((r) => ({ author: r.author, from_sender: r.mine, written_at: r.written_at, body: untrusted(r.body, "record") })),
});

export const FEEDBACK_OPS: Op[] = [
  define({
    name: "feedback_list",
    title: "Feedback notes",
    description:
      "The notes people sent the team from Send feedback: a bug or an idea in their words, the page they were on (path, RFP, window size, the build), whether a picture came with it, where it stands and the replies so far. Open ones (received, being worked on, a question for the sender) by default. A super admin's key only.",
    kind: "read",
    input: {
      status: z.enum(["open", "all"]).optional().describe("open (the default): not fixed and not turned down. all: every note."),
      days: z.number().int().min(1).max(365).optional().describe("Only notes sent in the last this many days."),
    },
    run: ({ db, agent }, { status, days }) => {
      if (!answerer(db, agent)) return { error: NOT_ANSWERER };
      const notes = allFeedback(db, { open: (status ?? "open") === "open", since: days ? new Date(Date.now() - days * DAY_MS).toISOString() : undefined });
      return {
        notes: notes.map(outOf),
        note: "Open a note's page in the app at its path to see what the sender saw; read its picture with feedback_picture. Answer with feedback_reply in plain words the sender understands, and set where it stands.",
      };
    },
  }),
  define({
    name: "feedback_picture",
    title: "A feedback note's picture",
    description: "The picture sent with a feedback note, as base64 WebP of 2,000 pixels or less on its longer side. Decode it to a file to look at it. A super admin's key only.",
    kind: "read",
    input: { note_id: z.string().min(1).max(200) },
    run: ({ db, agent }, { note_id }) => {
      if (!answerer(db, agent)) return { error: NOT_ANSWERER };
      const bytes = feedbackPicture(db, agent.on_behalf_of, note_id);
      return bytes ? { note_id, mime: "image/webp", base64: bytes.toString("base64") } : { error: `Note ${note_id} has no picture, or there is no such note.` };
    },
  }),
  define({
    name: "feedback_reply",
    title: "Answer a feedback note",
    description:
      "Answers a feedback note as Signet, and may say where it stands: received, working (being worked on), question (you need something from the sender), fixed, or wont_do. The sender reads it on My feedback, and Today tells them. Write to the sender in plain words, never about code or threads. Nothing is sent outside the app. A super admin's key only.",
    kind: "propose",
    input: {
      note_id: z.string().min(1).max(200),
      body: z.string().max(REPLY_MAX).optional().describe("The answer, a few plain sentences to the sender."),
      status: z.enum(FEEDBACK_STATUS).optional().describe("Where the note stands after this answer."),
    },
    run: ({ db, agent }, { note_id, body, status }) => {
      if (!answerer(db, agent)) return { error: NOT_ANSWERER };
      const done = replyToFeedback(db, { actor_id: agent.actor_id, answers: true }, note_id, { body: body ?? null, status: status ?? null });
      return done.ok ? { answered: true, note_id, status: done.status } : { error: done.message };
    },
  }),
];
