"use client";

import { useUndo, useHeld } from "@/components/shell/undo";
import type { ActResult } from "@/components/tsi/human-act";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";
import { weekdayMonthDay } from "@/lib/format/date";
import { useUsualDueDay } from "./expert-due";

/**
 * Signet Lite B6: one press puts every question waiting for one expert that this list shows on their one link. The
 * questions' words and due dates are on the page above the button, and the button says what really happens: "Send"
 * only when Signet emails them, else "Make one link" or "Add ... to their link". The press waits 6 s with Undo (D-522)
 * before anything is approved; the toast speaks only after the act returned ok. It is the primary; the single
 * question's approve beside it is the quiet "Approve only this question".
 */
export function SendToExpert({
  rfpId,
  person,
  questions,
  send,
  onLink,
  emails,
  hasLink,
}: {
  rfpId: string;
  person: { id: string; name: string };
  /** The questions waiting for this person, as shown, in order, each with its own due date. The press sends exactly these. */
  questions: Array<{ id: string; subject: string; due_at: string | null }>;
  /** Signet emails the expert their new link (email on, and no link yet). */
  emails: boolean;
  /** The expert already has a link on this RFP: the questions go on it and nothing is emailed. */
  hasLink: boolean;
  send: (
    rfp_id: string,
    sme_person_id: string,
    sme_question_ids: string[],
  ) => Promise<ActResult>;
  /** A new link is shown once, to copy, when nothing was emailed. */
  onLink?: (link: {
    path: string;
    expires_at?: string;
    emailed_to?: string | null;
  }) => void;
}) {
  const { hold } = useUndo();
  const key = `send-to-expert:${rfpId}:${person.id}`;
  const held = useHeld(key);
  const n = questions.length;
  const words = `${n} ${n === 1 ? "question" : "questions"}`;
  const ids = questions.map((q) => q.id);
  // D-300: a question with no day picked goes out due on the usual day, as Approve on one question does.
  const usual = useUsualDueDay();
  const usualWords = weekdayMonthDay(`${usual}T12:00:00.000Z`, "UTC");
  // The words say what really happens: Signet sends only when it emails them.
  const [idle, busy] = emails
    ? [`Send ${words} to ${person.name}`, `Sending ${words} to ${person.name}`]
    : hasLink
      ? [`Add ${words} to ${person.name}’s link`, `Adding ${words} to ${person.name}’s link`]
      : [`Make one link for ${words}`, `Making one link for ${words} for ${person.name}`];
  return (
    <section aria-labelledby={`${key}-h`} className="flex flex-col gap-2">
      <h3 id={`${key}-h`} className="text-table font-semibold">
        {person.name} has {words} waiting
      </h3>
      <ol className="flex list-decimal flex-col gap-1 ps-5 text-table">
        {questions.map((q) => (
          <li key={q.id}>
            <span className="block">{q.subject}</span>
            <span className="block whitespace-nowrap text-meta text-muted-foreground">Due {q.due_at ? weekdayMonthDay(q.due_at) : usualWords}</span>
          </li>
        ))}
      </ol>
      <div>
        <Button
          type="button"
          className="min-h-11"
          disabled={held}
          onClick={() =>
            hold({
              key,
              message: busy,
              commit: () => send(rfpId, person.id, ids),
              onCommitted: (r) => {
                const made = r as ActResult;
                if (made.path)
                  onLink?.({
                    path: made.path,
                    expires_at: made.expires_at,
                    emailed_to: made.emailed_to,
                  });
                toast(r.message);
              },
            })
          }
        >
          {held ? busy : idle}
        </Button>
      </div>
    </section>
  );
}
